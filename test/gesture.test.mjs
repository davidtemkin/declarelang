// test/gesture.test.mjs — the gesture-claim contract, driven by a REAL browser
// on both backends. The language rule (declare.md §8): the browser owns every
// gesture until a view claims one, and declaring the handler IS the claim — a
// claim takes exactly what the handler needs to fire, nothing more. The DOM
// backend realizes claims as per-element `touch-action` (dom-backend
// refreshTouchAction); the canvas backend arbitrates per gesture at its one
// shared element (claimAt / wheelTo). These pins hold the realization table
// (docs/system-design/gestures.md) against both:
//   - the app-root DEFAULTS: `manipulation` unclipped (pan + pinch stay the
//     user's), `pinch-zoom` clipped (a fixed window has no pan to keep), and
//     the repeal this rung IS — no more unconditional root `none`;
//   - per-view claims: a drag event → pinch-zoom, onTouch* → none, onWheel →
//     no touch-action at all (a wheel is not a touch gesture);
//   - a scroller DELEGATES both axes (`manipulation`) with per-axis
//     containment: it declares which axis IT scrolls, never that the other
//     is forbidden — the cross axis belongs to the enclosing regime;
//   - onWheel delivery: deltas + the `pinch` flag (ctrlKey wheels are
//     trackpad pinches), nearest-claim-wins, and an intervening scroller
//     keeping its wheel;
//   - the focus-zoom lock (viewport-lock.ts): an app that claimed every
//     finger rewrites the viewport meta while a field holds focus, and
//     restores it on blur.

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { test, summarize } from "./harness.mjs";
import { compile } from "../compiler/dist/compile-node.js";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { settled } from "./settle.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);

function findChrome() {
  for (const c of [process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean))
    if (existsSync(c)) return c;
  throw new Error("no Chrome found — set PUPPETEER_EXECUTABLE_PATH");
}

// One view per claim rung, plus a scroller INSIDE the wheel claimant (the
// delegation-beats-claim arbitration case). The App itself claims nothing, so
// the root shows the default.
const CLAIMS_RAW = `App [ width = 640, height = 400, fill = #202830,
    wdx: number = 0,
    wdy: number = 0,
    wpinch: boolean = false,
    sawX: number = -1,
    sawY: number = -1,
    drag: View [ x = 20, y = 20, width = 160, height = 100, fill = #334455,
        onPointerDown() { app.sawX = app.pointerX; app.sawY = app.pointerY },
        onDrag(e: PointerEvent) { },
        ],
    xdrag: View [ x = 200, y = 140, width = 160, height = 100, fill = #38495A, claim = x,
        onDrag(e: PointerEvent) { },
        ],
    mesa: View [ x = 200, y = 20, width = 160, height = 100, fill = #445566,
        onTouchStart(e: TouchEvent) { },
        ],
    holddrag: View [ x = 20, y = 140, width = 160, height = 100, fill = #405060,
        onHold(e: PointerEvent) { },
        onDrag(e: PointerEvent) { },
        ],
    zoomer: View [ x = 380, y = 20, width = 200, height = 300, fill = #2E3A45,
        onWheel(e: WheelEvent) { app.wdx = e.deltaX; app.wdy = e.deltaY; app.wpinch = e.pinch },
        pane: View [ x = 20, y = 120, width = 160, height = 120, fill = #3A4855, scrolls = y,
            tall: View [ x = 0, y = 0, width = 160, height = 400, fill = #46586A ],
            ],
        ],

    // the RECOGNIZED two-finger family (compositing.md §II.2): declaring it
    // claims the two-finger gesture, pan stays the page's — and the claim
    // covers the SUBTREE, so fingers landing on the interactive chip still
    // pinch this ancestor
    pincher: View [ x = 20, y = 260, width = 160, height = 100, fill = #2F4858,
        pstarts: number = 0,
        pends: number = 0,
        pscale: number = 0,
        pcx: number = 0,
        onPinchStart(e: PinchEvent) { this.pstarts = this.pstarts + 1 },
        onPinch(e: PinchEvent) { this.pscale = e.scale; this.pcx = e.center.x },
        onPinchEnd(e: PinchEvent) { this.pends = this.pends + 1 },
        chip: View [ x = 20, y = 20, width = 120, height = 60, fill = #3A5868,
            onClick() { },
            ],
        ],

    // drag + pinch composed: the drag keeps its pan claim, the pinch retires
    // pinch-zoom — nothing is left for the browser
    dragpinch: View [ x = 200, y = 260, width = 160, height = 100, fill = #354A58,
        onDrag(e: PointerEvent) { },
        onPinch(e: PinchEvent) { },
        ],
    ]`;

// An app with FULL GESTURE CONTROL (the raw touch family on the App) holding
// a native field — the focus-zoom lock's subject.
const LOCK_RAW = `App [ width = 640, height = 400, fill = #202830,
    onTouchStart(e: TouchEvent) { },
    field: TextInput [ x = 20, y = 20, width = 200, height = 30, fill = #3A4855 ],
    ]`;

// THE PAGE SHAPE (ruled 2026-07-29): an App scrolls by default and its
// scroller is the page — chrome opts out with ignoreScroll; a pane inside
// carries its own regime with its own sticky frame; a child parked beyond the
// cross axis is out of frame and adds nothing.
const PAGE_RAW = `App [ fill = #202830,
    bar: View [ ignoreScroll = true, width = { app.width }, height = 56, fill = #10202C ],
    column: View [ y = 56, width = { app.width }, height = 3000, fill = #223344,
        pane: View [ x = 40, y = 300, width = 300, height = 200, fill = #3A4855, scrolls = y,
            tall: View [ x = 0, y = 0, width = 300, height = 900, fill = #46586A ],
            tool: View [ ignoreScroll = true, x = 8, y = 8, width = 80, height = 24, fill = #FFAA00 ],
            ],
        ],
    parked: View [ x = { app.width + 40 }, y = 100, width = 200, height = 200, fill = #FF0000 ],
    ]`;

// A scrolling pane inside a drag view, and an x-claimed row inside a scrolling
// pane (docs/system-design/drag.md R9, §8 items 2–3): a pane keeps its own axes.
const PANES_RAW = `App [ width = 400, height = 400, fill = #202830,
    owner: View [ x = 0, y = 0, width = 200, height = 300, fill = #444444, onDrag(e: PointerEvent) { },
        pane: View [ x = 10, y = 10, width = 180, height = 200, scrolls = y, View [ width = 10, height = 1000 ] ] ],
    list: View [ x = 210, y = 0, width = 180, height = 300, scrolls = y,
        row: View [ width = 180, height = 60, claim = x, fill = #888888, onDrag(e: PointerEvent) { } ],
        View [ y = 60, width = 10, height = 1000 ] ] ]`;
const panesCompiled = await compile(PANES_RAW);
assert.deepEqual(panesCompiled.errors, [], "panes fixture compiles clean");
const claimsCompiled = await compile(CLAIMS_RAW);
assert.deepEqual(claimsCompiled.errors, [], "claims fixture compiles clean");
const lockCompiled = await compile(LOCK_RAW);
assert.deepEqual(lockCompiled.errors, [], "lock fixture compiles clean");

// (the pages' runtime is the engine's — its entry answers the index's names)
const RUNTIME_ENTRY = "/dist/engine/instantiate.js";
const pageHtml = (backendClass, compiled, { embedded = false } = {}) => `<!doctype html>
<meta charset="utf-8">
<style>html,body{margin:0;padding:0}</style>
${embedded ? '<div data-declare-app="1"><div id="host"></div></div>' : '<div id="host"></div>'}
<script type="module">
  import { renderProgram, ${backendClass} } from "${RUNTIME_ENTRY}";
  window.__app = renderProgram(JSON.parse(${JSON.stringify(JSON.stringify(compiled.program))}), document.getElementById("host"), new ${backendClass}());
  requestAnimationFrame(() => requestAnimationFrame(() => { window.__rendered = true; }));
</script>`;

const pageCompiled = await compile(PAGE_RAW);
assert.deepEqual(pageCompiled.errors, [], "page fixture compiles clean");

// An App that fits the window and says so: its panes scroll, its window does not.
const FIT_RAW = `App [ scrolls = none, fill = #202830,
    box: View [ x = 40, y = 200, width = 120, height = 40, fill = #66AA88 ]
    ]`;
const fitCompiled = await compile(FIT_RAW);
assert.deepEqual(fitCompiled.errors, [], "fitting-app fixture compiles clean");

// Selection realization on a COARSE pointer (claim-surface.md): explicit
// `user-select: text` islands inside a `none` page feed iOS's pan-stealing
// text gesture, so on touch devices selection stays at web defaults.
const COARSE_RAW = `App [ width = 640, height = 400, fill = #202830,
    label: Text [ x = 20, y = 20, text = "selectable prose", selectable = true ],
    ]`;
const coarseCompiled = await compile(COARSE_RAW);
assert.deepEqual(coarseCompiled.errors, [], "coarse fixture compiles clean");

// THE SUBTRACTIVE SELECTION REALIZATION (ruled 2026-07-30): `none` on exactly
// the text leaves whose effective `selectable` is false, platform defaults +
// the stamp on the rest, `text` never written on painted content — one
// realization for both pointer kinds. Markdown carries the flow-species
// default (a document is selectable unless somebody says otherwise).
const SEL_RAW = `App [ width = 640, height = 700, fill = #202830,
    prose: Text [ x = 20, y = 20, text = "selectable prose", selectable = true ],
    label: Text [ x = 20, y = 60, text = "plain label" ],
    doc: Markdown [ x = 20, y = 100, width = 300, text = "a **document** paragraph" ],
    card: View [ x = 20, y = 300, width = 300, height = 120, fill = #334455, selectable = false,
        vetoed: Markdown [ width = 280, text = "a vetoed document" ],
        onClick() { },
        ],
    region: View [ x = 20, y = 440, width = 300, height = 200, selectable = true,
        p1: Text [ y = 8, text = "first block" ],
        p2: Text [ y = 60, text = "second block" ],
        ],
    ]`;
const selCompiled = await compile(SEL_RAW);
assert.deepEqual(selCompiled.errors, [], "selection fixture compiles clean");

// THE SCROLL-AWARE WALK (ruled 2026-07-30): hovered/pressed hit where things
// PAINT, at any page or pane scroll; ignoreScroll chrome hits at its frame. The
// bar is declared last, so it paints — and is hit — over the page scrolled under it.
const WALK_RAW = `App [ fill = #202830,
    hd: boolean = { this.deep.hovered },
    pd: boolean = { this.deep.pressed },
    hbar: boolean = { this.bar.hovered },
    hi: boolean = { this.column.pane.inner.hovered },
    column: View [ y = 40, width = { app.width }, height = 3000, fill = #223344,
        pane: View [ x = 40, y = 1200, width = 300, height = 200, fill = #445566, scrolls = y, scrollStartY = 240,
            inner: View [ x = 0, y = 400, width = 300, height = 60, fill = #66AA88 ],
            tail: View [ x = 0, y = 800, width = 300, height = 40, fill = #223344 ] ],
        ],
    deep: View [ x = 40, y = 900, width = 200, height = 60, fill = #3A4855,
        onClick() { } ],
    bar: View [ ignoreScroll = true, width = { app.width }, height = 40, fill = #10202C ],
    ]`;
const walkCompiled = await compile(WALK_RAW);
assert.deepEqual(walkCompiled.errors, [], "walk fixture compiles clean");

// ROTATED LOCALIZATION (compositing.md Part II). The browser TARGETS through
// a CSS transform natively, but the view-local point does not come for free:
// `clientX - rect.left` against a transformed element measures inside the
// AABB, not the view (dom-backend localPoint is the inversion). One rotated
// frame records what its handlers hear; default pivot (top-left), 30°, so
// visual(local) = origin + R(30°)·local and nothing about the box is axis-
// aligned. The canvas backend answers through its own walk — same pins.
const ROT_RAW = `App [ width = 640, height = 400, fill = #202830,
    hx: number = -1,
    hy: number = -1,
    whx: number = -1,
    why: number = -1,
    frame: View [ x = 220, y = 90, width = 240, height = 160, fill = #334455, rotation = 30,
        onPointerDown(e: PointerEvent) { app.hx = e.x; app.hy = e.y },
        onWheel(e: WheelEvent) { app.whx = e.x; app.why = e.y },
        ],
    ]`;
const rotCompiled = await compile(ROT_RAW);
assert.deepEqual(rotCompiled.errors, [], "rotation fixture compiles clean");

// ── The iOS missing-cancel takeover (input.ts scroll-takeover detector) ─────
// Measured on the simulator (iOS 18.2, tools/internal/sim + ?probe): when an
// interior pane takes a live finger's gesture, iOS Safari sends NO
// pointercancel and NO touchcancel — scroll events simply begin mid-press,
// and the finger later lifts with a CLEAN pointerup. The router synthesizes
// the documented `e.canceled` release from the scroll itself; these pins
// hold the synthesis, the trailing-up swallow, the mouse immunity, and the
// containment guard — in Chrome, by hand-dispatching iOS's event order
// (Chrome's own gesture engine would have said pointercancel).
const TAKEOVER_RAW = `App [ width = 640, height = 400, fill = #202830,
    upClean: number = 0,
    upCanceled: number = 0,
    tEnds: number = 0,
    tCancels: number = 0,
    pane: View [ x = 20, y = 20, width = 300, height = 300, fill = #3A4855, scrolls = y,
        chip: View [ x = 10, y = 10, width = 120, height = 40, fill = #607080,
            onHold(e: PointerEvent) { },
            onDrag(e: PointerEvent) { },
            onPointerUp(e: PointerUpEvent) {
                if (e.canceled) app.upCanceled = app.upCanceled + 1;
                else app.upClean = app.upClean + 1;
            },
            ],
        tall: View [ x = 0, y = 60, width = 300, height = 900, fill = #46586A ],
        ],
    mesa: View [ x = 360, y = 20, width = 200, height = 200, fill = #445566,
        onTouchStart(e: TouchEvent) { },
        onTouchEnd(e: TouchEvent) { app.tEnds = app.tEnds + 1 },
        onTouchCancel(e: TouchEvent) { app.tCancels = app.tCancels + 1 },
        ],
    ]`;
const takeoverCompiled = await compile(TAKEOVER_RAW);
assert.deepEqual(takeoverCompiled.errors, [], "takeover fixture compiles clean");

// A click-to-jump (`scrollIntoView()`, block:start) inside a `scrolls = y` pane
// whose content overran its WIDTH — one unwrapped line is enough — must move
// the pane on y only. `overflow-x: hidden` is still a scroll container native
// scrollIntoView will shift, and `inline: start` pinned the target to the
// pane's left edge (the docs reference lost its margin, 2026-09-11). An x
// scroller keeps the leading-edge pin — a Miller strip's `"start"` still lands.
const JUMP_RAW = `App [ width = 640, height = 400, fill = #202830,
    pane: View [ x = 40, y = 40, width = 300, height = 200, fill = #3A4855, scrolls = y,
        wide: Text [ x = 24, y = 8, wrap = false, fontSize = 14, textColor = #FFFFFF,
            text = "an unwrapped line far wider than the pane, an unwrapped line far wider than the pane, and wider still" ],
        target: View [ x = 24, y = 600, width = 200, height = 40, fill = #66AA88 ],
        tail: View [ x = 0, y = 900, width = 300, height = 20, fill = #223344 ],
        ],
    strip: View [ x = 40, y = 260, width = 300, height = 100, fill = #2E3A45, scrolls = x,
        a: View [ x = 0, y = 0, width = 300, height = 100, fill = #334455 ],
        b: View [ x = 400, y = 0, width = 300, height = 100, fill = #445566 ],
        ],
    ]`;
const jumpCompiled = await compile(JUMP_RAW);
assert.deepEqual(jumpCompiled.errors, [], "jump fixture compiles clean");


// THE WHEEL HAS NO END (dom-backend setScroll, 2026-09-12): a momentum wheel
// stream is a decaying series of events with no terminator, and each event's
// scroll is followed by `scrollend` in the same task. Keyed to scrollend alone
// the `userScrolling` fact read FALSE for the whole gesture (Murmur run 2: a program
// yielding to it re-anchored between wheel events and fought the hand). Now
// wheel activity holds the fact until 160 ms of quiet.
const WHEEL_RAW = `App [ width = 640, height = 400, fill = #202830,
    pane: View [ x = 40, y = 40, width = 300, height = 200, fill = #3A4855, scrolls = y, scrollStartY = 800,
        tall: View [ x = 0, y = 0, width = 300, height = 1000, fill = #46586A ],
        ],
    ]`;
const wheelCompiled = await compile(WHEEL_RAW);
assert.deepEqual(wheelCompiled.errors, [], "wheel fixture compiles clean");

// A SCROLLER TAKES THE POINTER (2026-09-12): `scrolls` declares that a view
// answers drags and wheels over its box, so it is an input participant like any
// other and content BEHIND it is not reachable through it. The fixture is the
// shape that exposed the disagreement (Cadence run 5): a control declared
// before — and therefore beneath — a scrolling pane that covers it. Every
// renderer must agree that the pane takes the click and the button hears
// nothing; the app's fix is the declaration order, not the platform's walk.
const SINK_RAW = `App [ width = 640, height = 400, fill = #202830,
    hits: number = 0,
    under: View [ x = 40, y = 40, width = 200, height = 60, fill = #66AA88,
        onClick() { app.hits = app.hits + 1 } ],
    pane: View [ x = 0, y = 0, width = 640, height = 400, scrolls = y,
        tall: View [ x = 0, y = 0, width = 640, height = 1200 ],
        ],
    ]`;
// A field told `pointerEvents = none` takes no press: the press reaches the
// row beneath it (Ledger run 6: an invisible edit field over each grid cell
// took the row's press, because the native input was forced back to `auto`).
const INERT_FIELD_RAW = `App [ width = 640, height = 400, fill = white,
    presses: number = 0,
    fieldFocused: boolean = false,
    row: View [ x = 20, y = 20, width = 400, height = 60, fill = #EEEEFF,
        onClick() { app.presses = app.presses + 1 },
        f: TextInput [ x = 2, y = 10, width = 396, height = 40, opacity = 0, pointerEvents = none,
            accessibilityLabel = "Hidden", onFocus() { app.fieldFocused = true } ] ] ]`;
const inertFieldCompiled = await compile(INERT_FIELD_RAW);
assert.deepEqual(inertFieldCompiled.errors, [], "inert-field fixture compiles clean");
const sinkCompiled = await compile(SINK_RAW);
assert.deepEqual(sinkCompiled.errors, [], "scroller-sink fixture compiles clean");
// MODIFIERS: the keys held with a click reach the handler, as KeyEvent names them
const MODS_RAW = `App [ width = 400, height = 300, said: string = "",
    pad: View [ x = 20, y = 20, width = 200, height = 100, fill = #66AA88,
        onClick(e: PointerEvent) { app.said = (e.shift ? "shift " : "") + (e.meta ? "meta " : "") + (e.alt ? "alt " : "") + (e.ctrl ? "ctrl " : "") + "click" } ] ]`;
const modsCompiled = await compile(MODS_RAW);
assert.deepEqual(modsCompiled.errors, [], "modifiers fixture compiles clean");

// A PRESS CARRIED (input.ts click rule): the layout moves the pressed control out
// from under a pointer that stays put (Presentify run 8: a title field losing
// focus at the press reflowed the toolbar). The click is the pressed control's,
// never the neighbour's that slid in under the pointer.
const CARRIED_RAW = `App [ width = 400, height = 200, fill = white,
    shifted: boolean = false, a: number = 0, b: number = 0,
    pa: View [ x = { app.shifted ? 100 : 160 }, y = 20, width = 50, height = 40, fill = #88AACC,
        onPointerDown() { app.shifted = true }, onClick() { app.a = app.a + 1 } ],
    pb: View [ x = { app.shifted ? 160 : 300 }, y = 20, width = 50, height = 40, fill = #CC9988,
        onClick() { app.b = app.b + 1 } ] ]`;
const carriedCompiled = await compile(CARRIED_RAW);
assert.deepEqual(carriedCompiled.errors, [], "carried-press fixture compiles clean");

// RAISE RE-ASSERTS THE FRONT (view.ts raise): a view already last in the model is
// made last on the surface too — a sibling that travelled and came home (the focus
// ring) re-seats at the end of the parent, past the overlay layer, and a view
// rebuilt before that sibling then lands above the layer (Presentify run 8: the
// Edit menu under a rebuilt editor's inspector).
const RAISE_RAW = `App [ width = 400, height = 200, fill = white,
    a: View [ x = 0, y = 0, width = 200, height = 100, fill = #88AACC ],
    b: View [ x = 0, y = 0, width = 200, height = 100, fill = #CC9988 ] ]`;
const raiseCompiled = await compile(RAISE_RAW);
assert.deepEqual(raiseCompiled.errors, [], "raise fixture compiles clean");

// A PADDED PANE'S PINNED CHILD (dom-backend.ts seatScrollFrame): the pane's
// inset is its CSS padding, and the sticky frame must not sit inside it, or a
// pinned child paints the inset twice over (Ledger run 9's sheet foot).
const PADPIN_RAW = `App [ width = 400, height = 300, fill = white,
    pane: View [ x = 10, y = 10, width = 300, height = 200, scrolls = y, padding = [24, 0, 0, 16],
        layout: SimpleLayout [ axis = y ],
        View [ width = 100, height = 600, fill = #DDDDDD ],
        pin: View [ ignoreLayout = true, ignoreScroll = true, x = 0, y = 0, width = 50, height = 20, fill = #CC3333 ] ] ]`;
const padpinCompiled = await compile(PADPIN_RAW);
assert.deepEqual(padpinCompiled.errors, [], "padded-pin fixture compiles clean");

// DRAG HANDOFF (input.ts): controls inside views that claim a drag — a pan
// surface holding a Button and a Slider, a Carousel with a Button on its page,
// and a board that drags from a hold, holding a Button.
const HANDOFF_RAW = `App [ width = 640, height = 400, fill = #202830, theme = { look }, look: SanFrancisco [ ],
    taps: number = 0, panX: number = 0, grab: number = 0, held: number = 0, holdDragged: number = 0,
    surface: View [ x = 0, y = 0, width = 300, height = 200, fill = #334455,
        onDragStart() { app.grab = app.panX },
        onDrag(e: PointerEvent) { app.panX = app.grab + e.deltaX },
        tap: Button [ x = 20, y = 20, width = 80, height = 44, label = "T", onClick() { app.taps = app.taps + 1 } ],
        slider: Slider [ x = 20, y = 120, width = 200 ] ],
    deck: Carousel [ x = 320, y = 0, width = 300, height = 200,
        View [ fill = #446655, b: Button [ x = 20, y = 20, width = 80, height = 44, label = "B", onClick() { app.taps = app.taps + 1 } ] ],
        View [ fill = #554466 ] ],
    board: View [ x = 0, y = 220, width = 300, height = 160, fill = #443355,
        onHold() { app.held = app.held + 1 },
        onDrag(e: PointerEvent) { app.holdDragged = e.deltaX },
        card: Button [ x = 20, y = 20, width = 80, height = 44, label = "C", onClick() { app.taps = app.taps + 1 } ] ]
    ]`;
const handoffCompiled = await compile(HANDOFF_RAW);
assert.deepEqual(handoffCompiled.errors, [], "drag-handoff fixture compiles clean");

const pages = {
  "/dom-handoff": pageHtml("DomBackend", handoffCompiled),
  "/canvas-handoff": pageHtml("CanvasBackend", handoffCompiled),
  "/dom-carried": pageHtml("DomBackend", carriedCompiled),
  "/dom-raise": pageHtml("DomBackend", raiseCompiled),
  "/dom-padpin": pageHtml("DomBackend", padpinCompiled),
  "/canvas-carried": pageHtml("CanvasBackend", carriedCompiled),
  "/dom-inert-field": pageHtml("DomBackend", inertFieldCompiled),
  "/canvas-inert-field": pageHtml("CanvasBackend", inertFieldCompiled),
  "/dom-sink": pageHtml("DomBackend", sinkCompiled),
  "/canvas-sink": pageHtml("CanvasBackend", sinkCompiled),
  "/dom-mods": pageHtml("DomBackend", modsCompiled),
  "/canvas-mods": pageHtml("CanvasBackend", modsCompiled),
  "/dom-wheel": pageHtml("DomBackend", wheelCompiled),
  "/dom-jump": pageHtml("DomBackend", jumpCompiled),
  "/canvas-jump": pageHtml("CanvasBackend", jumpCompiled),
  "/dom-claims": pageHtml("DomBackend", claimsCompiled),
  "/dom-takeover": pageHtml("DomBackend", takeoverCompiled),
  "/canvas-claims": pageHtml("CanvasBackend", claimsCompiled),
  "/dom-lock": pageHtml("DomBackend", lockCompiled),
  "/dom-page": pageHtml("DomBackend", pageCompiled),
  "/dom-fit": pageHtml("DomBackend", fitCompiled),
  "/canvas-fit": pageHtml("CanvasBackend", fitCompiled),
  "/canvas-page": pageHtml("CanvasBackend", pageCompiled),
  // the CLAIMS app (fits its box) mounted INSIDE a marked host app — the
  // embedded-island root default, both backends
  "/dom-embedded": pageHtml("DomBackend", claimsCompiled, { embedded: true }),
  "/canvas-embedded": pageHtml("CanvasBackend", claimsCompiled, { embedded: true }),
  "/dom-coarse": pageHtml("DomBackend", coarseCompiled),
  "/dom-selection": pageHtml("DomBackend", selCompiled),
  "/dom-walk": pageHtml("DomBackend", walkCompiled),
  "/dom-rot": pageHtml("DomBackend", rotCompiled),
  "/canvas-rot": pageHtml("CanvasBackend", rotCompiled),
  "/canvas-panes": pageHtml("CanvasBackend", panesCompiled),
};

const server = http.createServer(async (req, res) => {
  const page = pages[req.url];
  if (page) {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(page);
    return;
  }
  const rel = req.url.startsWith("/dist/") ? path.join("runtime", req.url) : req.url;
  try {
    const body = await readFile(path.join(root, rel));
    res.writeHead(200, { "content-type": rel.endsWith(".js") ? "text/javascript" : "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${server.address().port}`;

const browser = await launchChrome({
  executablePath: findChrome(), headless: true, args: ["--no-sandbox"],
  defaultViewport: { width: 800, height: 600, deviceScaleFactor: 1 },
});
// The realization table is what a device that can TOUCH is given (a device that cannot gets no
// touch-action at all — dom-backend.ts touchCapable — checked on a page of its own below).
const page = await browser.newPage();
await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1, hasTouch: true });

async function open(route) {
  await page.goto(`${B}${route}`, { waitUntil: "load", timeout: 30000 });
  await page.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
}

const styleAt = (x, y) => page.evaluate(([px, py]) => {
  const el = document.elementFromPoint(px, py);
  return { touchAction: getComputedStyle(el).touchAction, tag: el.tagName };
}, [x, y]);

// ── DOM: the touch-action realization table ─────────────────────────────────

await open("/dom-claims");

await test("dom: the root default keys on page-scrollability — a fits-the-host app retires pan, keeps pinch", async () => {
  // 640×400 in an 800×600 viewport: the page has nowhere to go, so pan
  // retires (stilling the rubber-band) and pinch stays the user's. The old
  // unconditional root `none` stays repealed either way.
  const ta = await page.evaluate(() => getComputedStyle(document.querySelector("[data-declare-app]")).touchAction);
  assert.equal(ta, "pinch-zoom");
});

await test("dom: geometry, never an attribute, drives the root default — grow the app and pan returns", async () => {
  await page.evaluate(() => { window.__app.height = 2000; });
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector("[data-declare-app]")).touchAction === "manipulation",
    { timeout: 5000 });
  await page.evaluate(() => { window.__app.height = 400; });
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector("[data-declare-app]")).touchAction === "pinch-zoom",
    { timeout: 5000 });
});

await test("dom+canvas: an EMBEDDED island's root default never retires pan — `manipulation`", async () => {
  // The same fits-its-box app that reads `pinch-zoom` top-level (above): as
  // an island inside a host app, the finger belongs to the HOST page's
  // regime — pan and pinch chain to it; only double-tap zoom retires.
  await open("/dom-embedded");
  const domTa = await page.evaluate(() => getComputedStyle(document.querySelector("#host [data-declare-app]")).touchAction);
  assert.equal(domTa, "manipulation");
  await open("/canvas-embedded");
  const cvTa = await page.evaluate(() => getComputedStyle(document.querySelector("canvas")).touchAction);
  assert.equal(cvTa, "manipulation");
  await open("/dom-claims"); // restore the suite's working page
});

await test("dom+canvas: a scroller takes the click — the control beneath it hears nothing, in both renderers", async () => {
  for (const url of ["/dom-sink", "/canvas-sink"]) {
    await open(url);
    await page.mouse.click(140, 70);            // over the button, and over the pane covering it
    const hits = await page.evaluate(() => window.__declare.find("app").hits);
    assert.equal(hits, 0, `${url}: the pane took the point`);
  }
  await open("/dom-claims"); // restore the suite's working page
});

await test("dom+canvas: a TextInput with pointerEvents = \"none\" takes no press — the row beneath it does", async () => {
  for (const url of ["/dom-inert-field", "/canvas-inert-field"]) {
    await open(url);
    await page.mouse.click(220, 50);
    const r = await page.evaluate(() => { const a = window.__declare.find("app"); return { presses: a.presses, focused: a.fieldFocused }; });
    assert.deepEqual(r, { presses: 1, focused: false }, `${url}: the row took the press, the field did not`);
  }
  await open("/dom-claims"); // restore the suite's working page
});

await test("dom+canvas: a press the layout moves from under a still pointer clicks what was pressed, not what slid in", async () => {
  for (const url of ["/dom-carried", "/canvas-carried"]) {
    await open(url);
    await page.mouse.click(185, 40);            // on A; the press moves A away and slides B under the pointer
    const r = await page.evaluate(() => { const a = window.__declare.find("app"); return { a: a.a, b: a.b, shifted: a.shifted }; });
    assert.deepEqual(r, { a: 1, b: 0, shifted: true }, `${url}: A took its click`);
  }
  await open("/dom-claims"); // restore the suite's working page
});

await test("dom: raise() puts a view frontmost on the surface even when the model already has it last", async () => {
  await open("/dom-raise");
  const r = await page.evaluate(() => {
    const app = window.__app, a = app.a.$surface.element, b = app.b.$surface.element, parent = b.parentElement;
    parent.insertBefore(b, a);                 // the drift: last in the model, not last on the surface
    const drifted = parent.lastElementChild === a;
    app.b.raise();
    return { drifted, front: parent.lastElementChild === b, modelLast: app.children[app.children.length - 1] === app.b };
  });
  assert.deepEqual(r, { drifted: true, front: true, modelLast: true });
  await open("/dom-claims"); // restore the suite's working page
});

await test("dom+canvas: a click says which keys were held — shift, meta, alt, ctrl — in both renderers", async () => {
  for (const url of ["/dom-mods", "/canvas-mods"]) {
    await open(url);
    const said = () => page.evaluate(() => window.__declare.find("app").said);
    await page.mouse.click(120, 70);
    assert.equal(await said(), "click", `${url}: no keys held`);
    for (const [key, word] of [["Shift", "shift"], ["Meta", "meta"], ["Alt", "alt"], ["Control", "ctrl"]]) {
      await page.keyboard.down(key);
      await page.mouse.click(120, 70);
      await page.keyboard.up(key);
      assert.equal(await said(), `${word} click`, `${url}: ${key} held`);
    }
  }
  await open("/dom-claims"); // restore the suite's working page
});

await test("dom: a coarse pointer gets the same amended realization — none baseline, text on stamped leaves only", async () => {
  // The iOS pan-theft (claim-surface.md): explicit `text` islands inside a
  // `none` page make drags select instead of pan. On a touch device the root
  // never writes `none` and `selectable` writes no explicit `text`.
  const tp = await browser.newPage();
  await tp.setViewport({ width: 800, height: 600, hasTouch: true, isMobile: true });
  await tp.goto(`${B}/dom-coarse`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  const r = await tp.evaluate(() => ({
    coarse: matchMedia("(pointer: coarse)").matches,
    rootUS: document.querySelector("[data-declare-app]").style.userSelect || "(unset)",
    htmlUS: document.documentElement.style.userSelect,
    // AMENDED 2026-08-06 (selection edges): explicit `text` now lives on
    // stamped leaves and ONLY there — the page baseline is an inherited
    // <html> none, so gap presses find nothing selectable.
    strays: [...document.querySelectorAll("*")].some(
      (el) => el.style.userSelect === "text" && el.dataset.declareSelectable === undefined
        && el.tagName !== "INPUT" && el.tagName !== "TEXTAREA"),
  }));
  await tp.close();
  assert.equal(r.coarse, true, "fixture page must emulate a coarse pointer");
  assert.notEqual(r.rootUS, "none");
  assert.equal(r.htmlUS, "none", "the page baseline rides <html>");
  assert.equal(r.strays, false, "`text` only ever on stamped leaves");
});

await test("dom: the subtractive selection realization, amended — <html> none baseline, explicit `text` on exactly the stamped leaves", async () => {
  const tp = await browser.newPage();
  await tp.goto(`${B}/dom-selection`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  const r = await tp.evaluate(() => {
    const root = document.querySelector("[data-declare-app]");
    // (a text run is the element that holds its text itself)
    const runs = [...root.querySelectorAll("*")].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim().length > 0));
    const prose = runs.find((el) => el.textContent === "selectable prose");
    const label = runs.find((el) => el.textContent === "plain label");
    // The rich HOST is the flow's own element — the <p>'s direct parent (an
    // ancestor div would match a textContent probe and read unstamped).
    const hosts = [...root.querySelectorAll("p")].map((p) => p.parentElement);
    const doc = hosts.find((el) => el.textContent.includes("document paragraph"));
    const vetoed = hosts.find((el) => el.textContent.includes("vetoed document"));
    return {
      rootUS: root.style.userSelect || "(unset)",
      tapFlash: root.style.webkitTapHighlightColor,
      strayText: [...root.querySelectorAll("*")].some(
        (el) => el.style.userSelect === "text" && el.dataset.declareSelectable === undefined
          && el.tagName !== "INPUT" && el.tagName !== "TEXTAREA"),
      htmlUS: document.documentElement.style.userSelect,
      prose: { us: prose.style.userSelect || "(unset)", stamped: prose.dataset.declareSelectable === "1", pe: getComputedStyle(prose).pointerEvents },
      label: { us: getComputedStyle(label).userSelect, own: label.style.userSelect, stamped: "declareSelectable" in label.dataset },
      inRegion: (() => { const e = runs.find((el) => el.textContent === "first block"), c = getComputedStyle(e); return { us: c.userSelect, pe: c.pointerEvents, own: e.style.userSelect }; })(),
      doc: { us: doc.style.userSelect || "(unset)", stamped: doc.dataset.declareSelectable === "1" },
      vetoed: { us: vetoed.style.userSelect, stamped: "declareSelectable" in vetoed.dataset },
    };
  });
  await tp.close();
  assert.equal(r.rootUS, "(unset)", "the root DIV writes no user-select — the baseline rides <html>");
  assert.equal(r.htmlUS, "none", "the page baseline: painted UI is unselectable by default");
  assert.equal(r.tapFlash, "transparent", "the tap flash retires at the root — a painted UI draws its own feedback");
  assert.equal(r.strayText, false, "explicit `text` only on stamped leaves (AMENDED 2026-08-06)");
  assert.deepEqual(r.prose, { us: "text", stamped: true, pe: "auto" }, "selectable Text: explicit `text` + the stamp + a pointer target");
  assert.deepEqual(r.label, { us: "none", own: "", stamped: false }, "unselectable Text: the page's `none`, inherited, and nothing written on it");
  assert.deepEqual(r.inRegion, { us: "text", pe: "auto", own: "" }, "Text in a selectable view: selectable by inheritance, and nothing written on it");
  assert.deepEqual(r.doc, { us: "text", stamped: true }, "Markdown with no declaration: the flow-species default — a document selects");
  assert.deepEqual(r.vetoed, { us: "none", stamped: false }, "…and one `selectable = false` provision on the card vetoes it");
});

await test("dom: selection phase 2 — a selectable CONTAINER is a selection surface (gaps anchor like a page)", async () => {
  const tp = await browser.newPage();
  await tp.goto(`${B}/dom-selection`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  // settle past the region-flip's two frames
  await tp.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
  const r = await tp.evaluate(() => {
    const region = [...document.querySelectorAll("[data-declare-selectable]")]
      .find((el) => el.tagName === "DIV" && el.textContent.includes("first block") && el.textContent.includes("second block"));
    if (!region) return { found: false };
    const cs = getComputedStyle(region);
    return { found: true, pe: cs.pointerEvents, us: cs.webkitUserSelect || cs.userSelect };
  });
  await tp.close();
  assert.equal(r.found, true, "the selectable container carries the stamp");
  assert.equal(r.pe, "auto", "…and is a pointer target, so gap presses anchor on it");
  assert.equal(r.us, "text", "…with explicit text over the none baseline");
});

await test("dom: hovered/pressed hit where things PAINT — page scroll, pane scroll, ignoreScroll chrome", async () => {
  const tp = await browser.newPage();
  await tp.goto(`${B}/dom-walk`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  const flags = () => tp.evaluate(() => ({
    hd: window.__app.hd, pd: window.__app.pd, hbar: window.__app.hbar, hi: window.__app.hi,
    scrollY: window.scrollY,
  }));
  // Page scrolled: the deep button paints near the viewport top — hover and press it there.
  await tp.evaluate(() => window.scrollTo(0, 800));
  const rect = await tp.evaluate(() => {
    const r = window.__app.deep.$surface.element.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await tp.mouse.move(rect.x, rect.y);
  let f = await flags();
  assert.equal(f.hd, true, `deep hovers at its painted position (scrollY=${f.scrollY})`);
  await tp.mouse.down();
  f = await flags();
  assert.equal(f.pd, true, "and presses there");
  await tp.mouse.up();
  // The fixed bar, same scroll.
  await tp.mouse.move(100, 20);
  f = await flags();
  assert.equal(f.hbar, true, "ignoreScroll chrome hovers at its frame position");
  assert.equal(f.hd, false, "the content view a scroll away does not");
  // A pane-interior view, pane scrolled while the page is too.
  await tp.evaluate(() => {
    window.__app.column.pane.$surface.element.scrollTop = 390;
  });
  const irect = await tp.evaluate(() => {
    const r = window.__app.column.pane.inner.$surface.element.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await tp.mouse.move(irect.x, irect.y);
  f = await flags();
  assert.equal(f.hi, true, "a scrolled pane's content hovers where it paints");
  // viewAt keeps the CONTENT-space contract (the drag pairing) at any scroll.
  const va = await tp.evaluate(() => {
    const app = window.__app;
    return { deep: app.viewAt(140, 930) === app.deep, chrome: app.viewAt(140, 930 - window.scrollY) !== app.deep };
  });
  assert.equal(va.deep, true, "viewAt(contentX, contentY) answers the painted view");
  await tp.close();
});

// A window-local point of the 30°-rotated frame, in page coordinates
// (origin 220,90 — top-left pivot): visual = origin + R(30°)·local.
const rotAt = (lx, ly) => {
  const a = (30 * Math.PI) / 180;
  return { x: 220 + lx * Math.cos(a) - ly * Math.sin(a), y: 90 + lx * Math.sin(a) + ly * Math.cos(a) };
};

await test("dom: a ROTATED view hears view-local coordinates, not AABB arithmetic", async () => {
  const tp = await browser.newPage();
  await tp.goto(`${B}/dom-rot`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  const p = rotAt(30, 20);
  await tp.mouse.move(p.x, p.y);
  await tp.mouse.down();
  await tp.mouse.up();
  const got = await tp.evaluate(() => [window.__app.hx, window.__app.hy]);
  assert.ok(Math.abs(got[0] - 30) <= 1 && Math.abs(got[1] - 20) <= 1,
    `pointerdown at visual(30,20) localizes to (30,20) — got (${got[0]}, ${got[1]})`);
  // the vacated axis-aligned corner (inside the AABB, outside the rotated
  // box) belongs to whatever is beneath — the frame must NOT hear it
  await tp.evaluate(() => { window.__app.hx = -1; window.__app.hy = -1; });
  await tp.mouse.move(455, 95); // near the old top-right corner, now vacated by the swing
  await tp.mouse.down();
  await tp.mouse.up();
  const missed = await tp.evaluate(() => window.__app.hx);
  assert.equal(missed, -1, "a point the rotation vacated no longer hits the frame");
  await tp.close();
});

await test("dom: the wheel over a ROTATED claimant localizes the same way", async () => {
  const tp = await browser.newPage();
  await tp.goto(`${B}/dom-rot`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  const p = rotAt(200, 40);
  await tp.mouse.move(p.x, p.y);
  await tp.mouse.wheel({ deltaY: 60 });
  await new Promise((r) => setTimeout(r, 120));
  const got = await tp.evaluate(() => [window.__app.whx, window.__app.why]);
  assert.ok(Math.abs(got[0] - 200) <= 1 && Math.abs(got[1] - 40) <= 1,
    `wheel at visual(200,40) localizes to (200,40) — got (${got[0]}, ${got[1]})`);
  await tp.close();
});

await test("canvas: the rotated walk answers the same local point — parity", async () => {
  const tp = await browser.newPage();
  await tp.goto(`${B}/canvas-rot`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  const p = rotAt(30, 20);
  await tp.mouse.move(p.x, p.y);
  await tp.mouse.down();
  await tp.mouse.up();
  const got = await tp.evaluate(() => [window.__app.hx, window.__app.hy]);
  assert.ok(Math.abs(got[0] - 30) <= 1 && Math.abs(got[1] - 20) <= 1,
    `canvas pointerdown at visual(30,20) localizes to (30,20) — got (${got[0]}, ${got[1]})`);
  await tp.close();
});

await test("dom: a device that cannot touch is given no touch-action — the same claims, none written", async () => {
  // (desktop Safari pays for every element that carries one, touch or none: it rebuilds its map of
  // where input lands over the whole layer at each repaint)
  const mp = await browser.newPage();
  try {
    await mp.goto(`${B}/dom-claims`, { waitUntil: "load", timeout: 30000 });
    await mp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
    const inline = await mp.evaluate(() => [...document.querySelectorAll("*")].filter((e) => e.style?.touchAction).length);
    assert.equal(inline, 0, "no element carries a touch-action on a device with no touch");
    assert.equal(await mp.evaluate(() => navigator.maxTouchPoints), 0);
  } finally { await mp.close(); }
});

await test("dom: a drag event claims the drag, keeps pinch — `pinch-zoom`", async () => {
  assert.equal((await styleAt(100, 70)).touchAction, "pinch-zoom");
});

await test("dom: the AXIS-SCOPED claim (claim = x) keeps vertical pan — `pan-y pinch-zoom` (D8, claim-surface.md)", async () => {
  // The datagrid forcing case: a horizontal drag owns x while the page keeps
  // vertical pan — the browser's own arbitration runs the cross axis.
  assert.equal((await styleAt(280, 190)).touchAction, "pan-y pinch-zoom");
});

await test("dom: a TOUCH press lands app.pointerX/Y before onPointerDown fires", async () => {
  // A touch arrives with no prior move (a mouse always moves first, masking
  // the order): if the environment's coordinate write bubbled instead of
  // capturing, every delta-based drag would launch from the PREVIOUS
  // gesture's coordinates — the window-teleport bug (simulator 2026-07-29).
  await page.evaluate(() => { window.__app.sawX = -1; window.__app.sawY = -1; });
  const cdp = await page.createCDPSession();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 130, y: 60 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  const saw = await page.evaluate(() => [window.__app.sawX, window.__app.sawY]);
  assert.deepEqual(saw, [130, 60]);
});

await test("dom: a drag view suppresses the platform's long-press defaults on itself", async () => {
  // Selection and the iOS callout fire on the same stationary press as a
  // hold — a drag view (immediate or hold-gated) must not lose that race
  // (claim-surface.md; measured on the simulator: a title-bar hold-drag
  // became a text selection). Per-element: the page around it stays native.
  const r = await page.evaluate(() => {
    const drag = document.elementFromPoint(100, 70);   // the immediate-drag view
    const hold = document.elementFromPoint(100, 190);  // the hold-gated view
    const s1 = drag.style, s2 = hold.style;
    return { drag: [s1.userSelect, s1.webkitTouchCallout], hold: [s2.userSelect, s2.webkitTouchCallout] };
  });
  assert.deepEqual(r.drag, ["none", "none"]);
  assert.deepEqual(r.hold, ["none", "none"]);
});

await test("dom: the raw touch family claims every finger — `none`", async () => {
  assert.equal((await styleAt(280, 70)).touchAction, "none");
});

await test("dom: the onPinch family claims the two-finger gesture, pan stays — `pan-x pan-y` (compositing.md §II.2)", async () => {
  // (30, 310) is the pincher itself, beside its chip — touch-action rides the
  // declaring element and covers the subtree by CSS's own chain rule.
  assert.equal((await styleAt(30, 310)).touchAction, "pan-x pan-y");
});

await test("dom: drag + pinch composed leaves the browser nothing — `none`", async () => {
  assert.equal((await styleAt(280, 310)).touchAction, "none");
});

await test("dom: two fingers over the pinch subtree deliver a recognized pinch — cumulative scale, root-space center", async () => {
  // The fingers land on the interactive CHIP (its own sink), and the gesture
  // still belongs to the declaring ancestor — resolution's pinch-owner walk.
  const r = await page.evaluate(() => {
    const chip = document.elementFromPoint(90, 310); // inside pincher.chip
    const fire = (type, id, x, y) => chip.dispatchEvent(new PointerEvent(type, {
      pointerId: id, pointerType: "touch", clientX: x, clientY: y, bubbles: true, cancelable: true,
    }));
    fire("pointerdown", 71, 60, 300);
    fire("pointerdown", 72, 120, 300);   // second finger: pinchStart (spread 60)
    fire("pointermove", 71, 40, 300);
    fire("pointermove", 72, 140, 300);   // spread 100 → cumulative scale 5/3
    fire("pointerup", 71, 40, 300);      // either finger lifting ends it
    fire("pointerup", 72, 140, 300);
    const p = window.__app.children.find((c) => c.pstarts !== undefined);
    return { starts: p.pstarts, ends: p.pends, scale: p.pscale, cx: p.pcx };
  });
  assert.equal(r.starts, 1, "one pinchStart per pair of fingers");
  assert.equal(r.ends, 1, "one pinchEnd when a finger lifts");
  assert.ok(Math.abs(r.scale - 5 / 3) < 0.01, `cumulative scale ≈ 1.667, got ${r.scale}`);
  assert.equal(r.cx, 90, "center is the fingers' midpoint in root space");
});

await test("dom: onWheel is not a touch claim — no touch-action of its own", async () => {
  // The zoomer inherits the root's effective policy; its own computed value is
  // the CSS initial `auto` (touch suppression rides the ancestor chain).
  assert.equal((await styleAt(470, 60)).touchAction, "auto");
});

await test("dom: a scroller delegates BOTH axes — the cross axis belongs to the enclosing regime", async () => {
  // A pane declares which axis IT scrolls; it never declares that the other
  // axis is forbidden. `pan-y pinch-zoom` did exactly that — measured on the
  // desktop (2026-07-31): a `scrolls = y` Files column inside an 800px stage
  // on a 402px phone forbade the horizontal pan that was the only way to
  // reach the rest of the stage. `manipulation` permits both pans (plus
  // pinch), so the browser routes each axis to the nearest ancestor that
  // scrolls it — which is what scroll chaining IS.
  assert.equal((await styleAt(460, 200)).touchAction, "manipulation");
});

await test("dom: overscroll containment is PER-AXIS — the undeclared axis chains out", async () => {
  // `contain` keeps a pane's own rubber-band off the page (the
  // keeps-to-its-frame ruling) — but only on an axis the pane actually
  // scrolls. On the other axis it has no scroll of its own to contain, and
  // containment only severed the outer regime.
  const r = await page.evaluate(() => {
    const el = document.elementFromPoint(460, 200).closest("[data-declare-scroll]");
    const s = getComputedStyle(el);
    return { x: s.overscrollBehaviorX, y: s.overscrollBehaviorY, scrolls: el.style.overflowY };
  });
  assert.equal(r.scrolls, "auto", "fixture pane scrolls y");
  assert.equal(r.y, "contain", "the declared axis keeps to its frame");
  assert.equal(r.x, "auto", "the undeclared axis chains to whatever encloses it");
});

await test("dom: a hidden pane's scroll offset is the MODEL's, re-asserted when it can take it", async () => {
  // A `display: none` scroller is not a scroller: the browser refuses the
  // write, reports 0 for the read, and (WebKit) restores its own private
  // offset on show. So "open this panel at the top" — a write while the pane
  // is still hidden — lost both ways: swallowed going in, overwritten coming
  // back. Measured on iOS 18.2 with the weather app's city page (the model
  // read 0 over content scrolled 1553px) and headlessly here in the other
  // direction, Chrome dropping the offset instead of restoring it. Either
  // way the rule is the same: the model is the authority, and the surface
  // takes it at the first moment it can.
  const r = await page.evaluate(async () => {
    const settle = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const pane = window.__app.zoomer.pane;
    const el = document.querySelector("[data-declare-scroll]");
    pane.visible = false;
    await settle();
    pane.scrollY = 200;              // the write a hidden pane cannot take
    await settle();
    const whileHidden = Math.round(el.scrollTop);
    pane.visible = true;
    await settle();
    return { whileHidden, dom: Math.round(el.scrollTop), model: Math.round(pane.scrollY) };
  });
  assert.equal(r.whileHidden, 0, "a hidden scroller cannot hold an offset at all — the premise");
  assert.equal(r.model, 200, "the model holds what the program set while the pane was hidden");
  assert.equal(r.dom, 200, "and the surface carries it once the pane is showable again");
});

await test("dom: a request past the end leaves the model at the offset the box took — once the update is over, and when already there", async () => {
  const r = await page.evaluate(async () => {
    const pane = window.__app.zoomer.pane;
    const el = document.querySelector("[data-declare-scroll]");
    const max = el.scrollHeight - el.clientHeight;
    // the box may only be behind the update that asked (a virtualized extent
    // lands after the write), so the clamp is reported when that update is
    // over: a microtask, never a scroll event
    const over = () => new Promise((f) => queueMicrotask(() => queueMicrotask(f)));
    pane.scrollTo(max + 500);
    await over();
    const first = { model: Math.round(pane.scrollY), dom: Math.round(el.scrollTop) };
    pane.scrollTo(max + 900);        // already clamped there: the box writes nothing, sends no event
    await over();
    const again = { model: Math.round(pane.scrollY), dom: Math.round(el.scrollTop) };
    pane.scrollTo(0);
    return { max: Math.round(max), first, again };
  });
  assert.ok(r.max > 0, "the pane scrolls");
  assert.deepEqual(r.first, { model: r.max, dom: r.max }, "clamped, without waiting for a scroll event");
  assert.deepEqual(r.again, { model: r.max, dom: r.max }, "a request the box was already clamped to still leaves the model true");
});

await test("dom: onHold + drag handlers = the HOLD-GATED claim — nothing at touchdown", async () => {
  // The pair claims the finger at the hold, so the element carries NO
  // touch-action of its own (the quick swipe stays the browser's pan).
  assert.equal((await styleAt(100, 190)).touchAction, "auto");
});

await test("dom: the hold-gated claim engages at the hold — post-hold touchmoves are suppressed", async () => {
  await page.evaluate(() => {
    window.__tmPrevented = null;
    window.addEventListener("touchmove", (e) => { window.__tmPrevented = e.defaultPrevented; }, { passive: true });
  });
  // Press and WAIT past the hold window (500ms), then move: the claim is live
  // and the browser's pan is kept out.
  await page.touchscreen.touchStart(100, 190);
  await new Promise((r) => setTimeout(r, 800));
  await page.touchscreen.touchMove(140, 240);  // well past every slop, so the move dispatches
  await new Promise((r) => setTimeout(r, 100));
  const held = await page.evaluate(() => window.__tmPrevented);
  await page.touchscreen.touchEnd();
  assert.equal(held, true, "post-hold move belongs to the app");
  // Control: press and move IMMEDIATELY — no hold, no claim, the browser keeps it.
  await page.evaluate(() => { window.__tmPrevented = null; });
  await page.touchscreen.touchStart(100, 190);
  await page.touchscreen.touchMove(120, 220);
  await new Promise((r) => setTimeout(r, 100));
  const quick = await page.evaluate(() => window.__tmPrevented);
  await page.touchscreen.touchEnd();
  assert.equal(quick, false, "a quick swipe stays the browser's");
});

// ── DOM: wheel delivery ─────────────────────────────────────────────────────

await test("dom: onWheel hears the wheel over its view, with the deltas", async () => {
  await page.mouse.move(470, 60);
  await page.mouse.wheel({ deltaY: 40 });
  await page.waitForFunction(() => window.__app.wdy === 40, { timeout: 5000 });
});

await test("dom: a trackpad pinch arrives on the wheel stream with `pinch` set", async () => {
  await page.evaluate(() => {
    document.elementFromPoint(470, 60).dispatchEvent(new WheelEvent("wheel", {
      deltaY: -20, ctrlKey: true, bubbles: true, cancelable: true, clientX: 470, clientY: 60,
    }));
  });
  await page.waitForFunction(() => window.__app.wpinch === true && window.__app.wdy === -20, { timeout: 5000 });
});

await test("dom: an intervening scroller keeps its wheel — delegation beats the claim", async () => {
  const before = await page.evaluate(() => window.__app.wdy);
  await page.mouse.move(460, 200);
  await page.mouse.wheel({ deltaY: 60 });
  await page.waitForFunction(() => window.__app.zoomer.pane.scrollY > 0, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__app.wdy), before, "the claimant never heard it");
});

await test("dom: an intervening scroller keeps only the axis it scrolls — a sideways wheel over a vertical pane reaches the claimant", async () => {
  const sy = await page.evaluate(() => window.__app.zoomer.pane.scrollY);
  await page.mouse.move(460, 200);
  await page.mouse.wheel({ deltaX: 50 });
  await page.waitForFunction(() => window.__app.wdx === 50, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__app.zoomer.pane.scrollY), sy, "the pane did not move");
});

await test("dom: while pinch-zoomed, scroller containment yields to viewport panning", async () => {
  // The measured iOS trap (2026-07-28): zoomed panning is scroll chaining, so
  // a full-height pane's `overscroll-behavior: contain` makes the app's bottom
  // band unreachable at any zoom > 1. The runtime relaxes scrollers exactly
  // while zoomed, via a document class driven by the visualViewport scale.
  const cdp = await page.createCDPSession();
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await page.waitForFunction(() => document.documentElement.classList.contains("declare-zoomed"), { timeout: 5000 });
  const zoomed = await page.evaluate(() => {
    const sc = document.querySelector("[data-declare-scroll]");
    const cs = getComputedStyle(sc);
    return { ob: cs.overscrollBehaviorY ?? cs.overscrollBehavior, ta: cs.touchAction };
  });
  assert.equal(zoomed.ob, "auto", "containment relaxed while zoomed");
  assert.equal(zoomed.ta, "auto", "panning unrestricted while zoomed");
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await page.waitForFunction(() => !document.documentElement.classList.contains("declare-zoomed"), { timeout: 5000 });
  const back = await page.evaluate(() => {
    const sc = document.querySelector("[data-declare-scroll]");
    const cs = getComputedStyle(sc);
    return { ob: cs.overscrollBehaviorY ?? cs.overscrollBehavior, ta: cs.touchAction };
  });
  assert.equal(back.ob, "contain", "containment restored at scale 1 (on the axis it scrolls)");
  assert.equal(back.ta, "manipulation", "delegation value restored at scale 1");
  await cdp.detach();
});

// ── Canvas: the same contract at one shared element ─────────────────────────

await open("/canvas-claims");

await test("canvas: the shared element carries the same size-keyed root default", async () => {
  const ta = await page.evaluate(() => getComputedStyle(document.querySelector("canvas")).touchAction);
  assert.equal(ta, "pinch-zoom");
});

await test("canvas: a touch landing on the raw-touch view is claimed at touchstart", async () => {
  const prevented = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const touch = new Touch({ identifier: 1, target: canvas, clientX: 280, clientY: 70 });
    const p = !canvas.dispatchEvent(new TouchEvent("touchstart", {
      touches: [touch], changedTouches: [touch], bubbles: true, cancelable: true,
    }));
    // lift the finger — a claim lives exactly as long as its gesture
    canvas.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [touch], bubbles: true }));
    return p;
  });
  assert.equal(prevented, true);
});

await test("canvas: the pinch claim engages at the SECOND finger — one finger pans, two are the app's", async () => {
  const r = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const mk = (id, x, y) => new Touch({ identifier: id, target: canvas, clientX: x, clientY: y });
    const fire = (type, touches) => !canvas.dispatchEvent(new TouchEvent(type, {
      touches, changedTouches: touches, bubbles: true, cancelable: true,
    }));
    // one finger over the pinch view: start unclaimed, move unclaimed (pan is the page's)
    const a = mk(21, 90, 310);
    const one = { start: fire("touchstart", [a]), move: fire("touchmove", [mk(21, 94, 314)]) };
    // the second finger lands: the pair is the app's
    const b = mk(22, 130, 310);
    const two = { start: fire("touchstart", [a, b]), move: fire("touchmove", [mk(21, 80, 310), mk(22, 140, 310)]) };
    canvas.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [a, b], bubbles: true }));
    return { one, two };
  });
  assert.deepEqual(r.one, { start: false, move: false }, "single finger stays the enclosing regime's");
  assert.deepEqual(r.two, { start: true, move: true }, "two fingers over the pinch subtree are claimed");
});

await test("canvas: a single-finger move over the drag claimant is suppressed; a landing elsewhere is not", async () => {
  const r = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const fire = (type, x, y, cancelable) => {
      const touch = new Touch({ identifier: 9, target: canvas, clientX: x, clientY: y });
      return !canvas.dispatchEvent(new TouchEvent(type, {
        touches: [touch], changedTouches: [touch], bubbles: true, cancelable,
      }));
    };
    const end = () => canvas.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [], bubbles: true }));
    // over the drag view: start unclaimed (a tap must stay cheap), move claimed
    const startedOnDrag = fire("touchstart", 100, 70, true);
    const movedOnDrag = fire("touchmove", 104, 74, true);
    end();
    // over dead background: neither
    const startedOnBg = fire("touchstart", 320, 380, true);
    const movedOnBg = fire("touchmove", 324, 384, true);
    end();
    return { startedOnDrag, movedOnDrag, startedOnBg, movedOnBg };
  });
  assert.deepEqual(r, { startedOnDrag: false, movedOnDrag: true, startedOnBg: false, movedOnBg: false });
});

await test("canvas: onWheel hears the wheel; an intervening scroller keeps its own", async () => {
  const wheel = (x, y, deltaY, ctrlKey = false) => page.evaluate(([px, py, dy, ck]) => {
    document.querySelector("canvas").dispatchEvent(new WheelEvent("wheel", {
      deltaY: dy, ctrlKey: ck, bubbles: true, cancelable: true, clientX: px, clientY: py,
    }));
  }, [x, y, deltaY, ctrlKey]);
  await wheel(470, 60, 40);
  await page.waitForFunction(() => window.__app.wdy === 40, { timeout: 5000 });
  await wheel(470, 60, -20, true); // a trackpad pinch is a ctrlKey wheel
  await page.waitForFunction(() => window.__app.wpinch === true && window.__app.wdy === -20, { timeout: 5000 });
  const before = await page.evaluate(() => window.__app.wdy);
  await wheel(460, 200, 60);
  await page.waitForFunction(() => window.__app.zoomer.pane.scrollY > 0, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__app.wdy), before, "the claimant never heard it");
  // …along the axis it scrolls only: a sideways wheel over the vertical pane reaches the claimant
  const sy = await page.evaluate(() => window.__app.zoomer.pane.scrollY);
  await page.evaluate(() => document.querySelector("canvas").dispatchEvent(new WheelEvent("wheel", { deltaX: 50, bubbles: true, cancelable: true, clientX: 460, clientY: 200 })));
  await page.waitForFunction(() => window.__app.wdx === 50, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__app.zoomer.pane.scrollY), sy, "the pane did not move");
});

// ── The focus-zoom lock ─────────────────────────────────────────────────────

// ── An App with scrolls = none: the page is not its scroller ────────────────

for (const r of ["dom", "canvas"]) {
  await open(`/${r}-fit`);
  await test(`${r}: a page that fits the window does not bounce, and its scroll is not the App's`, async () => {
    const got = await page.evaluate(async () => {
      const a = window.__app, frame = () => new Promise((f) => requestAnimationFrame(() => f()));
      const bounce = getComputedStyle(document.documentElement).overscrollBehaviorY;
      const before = a.box.rootBounds().y;
      // Safari moves the document under a page like this one while it
      // rubber-bands; a script scroll of a stretched document stands in for it
      const tall = document.body.appendChild(document.createElement("div"));
      tall.style.height = "3000px";
      window.scrollTo(0, 200);
      await frame(); await frame();
      const out = { bounce, docY: window.scrollY, appY: a.scrollY, before, after: a.box.rootBounds().y };
      window.scrollTo(0, 0); tall.remove();
      return out;
    });
    assert.equal(got.bounce, "none", "no elastic overscroll on the page");
    assert.equal(got.docY, 200, "the stretched document did scroll");
    assert.equal(got.appY, 0, "the App's scrollY stays 0");
    assert.equal(got.after, got.before, "and root-space geometry does not move with the document");
  });
}

// ── The page shape: App scrolls as the document; ignoreScroll rides frames ──

await open("/dom-page");

await test("dom: a page the App scrolls keeps the platform's bounce", async () => {
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY), "auto");
});

await test("dom: the App's content scrolls as the PAGE — the document owns the extent", async () => {
  const r = await page.evaluate(() => {
    const rootEl = document.querySelector("[data-declare-app]");
    return {
      docH: document.documentElement.scrollHeight,
      docW: document.documentElement.scrollWidth,
      rootOv: getComputedStyle(rootEl).overflow,
      elH: rootEl.getBoundingClientRect().height,
      rootTA: getComputedStyle(rootEl).touchAction,
    };
  });
  // v3 realization (the WebKit-safe one): the root ELEMENT is sized to the
  // content extent on the declared axis — the box itself is the scroll range —
  // and `overflow: clip` holds exact frame containment on every other axis
  assert.ok(r.elH >= 3000, `the root element realizes the extent (got ${r.elH})`);
  assert.ok(r.docH >= 3000, `so the content extends the document (got ${r.docH})`);
  assert.equal(r.rootOv, "clip", "containment is uniform overflow:clip — no per-axis pair");
  assert.equal(r.docW, 800, "the cross axis is out of frame — the parked child adds no width");
  assert.equal(r.rootTA, "manipulation", "a scrollable page keeps pan with the user");
});

await test("dom: scrollTo on the App drives the PAGE — the root has no scroll box of its own", async () => {
  // The page realization sizes the root element to its content and wears
  // `overflow: clip`, so the DOCUMENT scrolls it and `scrollTop` on the element
  // is inert — `app.scrollY = …` was a dead write for exactly this reason. The
  // verb has to reach the regime that actually scrolls.
  const r = await page.evaluate(async () => {
    window.scrollTo({ top: 0 });
    window.__app.scrollTo(500);
    await new Promise((res) => setTimeout(res, 200));
    const mid = Math.round(window.scrollY);
    window.__app.scrollTo(Infinity);
    await new Promise((res) => setTimeout(res, 200));
    const end = Math.round(window.scrollY);
    window.scrollTo({ top: 0 });
    return { mid, end, max: document.documentElement.scrollHeight - window.innerHeight };
  });
  assert.equal(r.mid, 500, "the page went where the verb asked");
  assert.ok(r.end >= r.max - 1, `scrollTo(Infinity) is the far end (got ${r.end} of ${r.max})`);
});

await test("dom: ignoreScroll chrome rides the window — fixed through a real page scroll, no extent added", async () => {
  const r = await page.evaluate(async () => {
    const bar = [...document.querySelectorAll("[data-declare-ignorescroll]")]
      .find((el) => el.getBoundingClientRect().height === 56);
    const before = bar.getBoundingClientRect().top;
    window.scrollTo({ top: 500 });
    await new Promise((res) => setTimeout(res, 300));
    return { pos: bar.style.position, before, after: bar.getBoundingClientRect().top, scrollY: window.__app.scrollY };
  });
  assert.equal(r.pos, "fixed");
  assert.equal(r.before, 0);
  assert.equal(r.after, 0, "the bar held still while the page moved");
  assert.equal(r.scrollY, 500, "app.scrollY mirrors the page scroll");
  await page.evaluate(() => window.scrollTo({ top: 0 }));
});

await test("dom: a DECLARED initial scroll offset actually lands", async () => {
  // `attach` builds the tree DETACHED and attachRoot inserts it afterwards, so
  // during attach a scroller has no layout and nothing to scroll: the push that
  // rode `scrollY`'s own attribute write clamped to zero, and the write's
  // equality gate then made the value permanently unreachable — the attribute
  // read 120 while the surface sat at 0, and no later assignment of 120 could
  // ever reconcile them. Found 2026-07-31 writing a native probe that needed a
  // scrolled pane to mean anything and silently got an unscrolled one.
  const tp = await browser.newPage();
  await tp.goto(`${B}/dom-walk`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  const r = await tp.evaluate(() => {
    const pane = window.__app.column.pane;
    const el = pane.$surface.element;
    return { attr: pane.scrollY, dom: el.scrollTop,
             innerTop: Math.round(pane.inner.$surface.element.getBoundingClientRect().top),
             paneTop: Math.round(el.getBoundingClientRect().top) };
  });
  await tp.close();
  assert.equal(r.attr, 240, "the fixture declares scrollY = 240");
  assert.equal(r.dom, 240, "…and the surface is actually scrolled there, not clamped to 0");
  assert.equal(r.innerTop - r.paneTop, 400 - 240, "content sits at its declared offset minus the scroll");
});

await test("dom: page-regime chrome is never STRANDED in a pane's sticky frame", async () => {
  // Adoption into a sticky frame is a DOM move, and it used to be one-way. At
  // attach the app root is not yet stamped `data-declare-app`, so
  // applyScrollStyle takes its PANE branch and marks it `data-declare-scroll`
  // — every ignoreScroll child was adopted into a frame, and nothing moved
  // them back once attachRoot re-resolved them to the page regime. The result
  // was `position: fixed` chrome painting inside a `position: sticky`
  // stacking context clipped by the root's `overflow: clip`: it composites
  // correctly most of the time, and on an iPad in landscape the homepage's
  // header intermittently vanished or painted below a gap (2026-07-31).
  const r = await page.evaluate(() => {
    const root = document.querySelector("[data-declare-app]");
    const chrome = [...root.querySelectorAll("[data-declare-ignorescroll]")];
    const inFrame = (el) => el.parentElement?.dataset.declareScrollframe !== undefined;
    const pane = root.querySelector("[data-declare-scroll]");
    const paneChrome = [...pane.querySelectorAll("[data-declare-ignorescroll]")];
    return {
      pageChrome: chrome.filter((el) => !paneChrome.includes(el))
        .map((el) => ({ stranded: inFrame(el), pos: el.style.position })),
      paneChrome: paneChrome.map((el) => ({ inFrame: inFrame(el), pos: el.style.position })),
      emptyFramesLeftBehind: [...root.querySelectorAll("[data-declare-scrollframe]")]
        .filter((f) => f.childElementCount === 0).length,
    };
  });
  for (const c of r.pageChrome) {
    assert.equal(c.stranded, false, "page chrome sits under its own parent, not a frame");
    assert.equal(c.pos, "fixed", "…and is viewport-fixed");
  }
  assert.ok(r.paneChrome.length > 0, "fixture has pane chrome too");
  for (const c of r.paneChrome) assert.equal(c.inFrame, true, "pane chrome DOES ride its pane's frame");
  assert.equal(r.emptyFramesLeftBehind, 0, "an adopt-nobody frame is cleaned up");
});

await test("dom: a pane's ignoreScroll toolbar rides the pane's frame (the sticky frame)", async () => {
  const r = await page.evaluate(async () => {
    const pane = [...document.querySelectorAll("[data-declare-scroll]")][0];
    const frame = pane.querySelector("[data-declare-scrollframe]");
    const tool = frame === null ? null : frame.querySelector("[data-declare-ignorescroll]");
    const before = tool.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    pane.scrollTop = 400;
    await new Promise((res) => setTimeout(res, 250));
    const after = tool.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    return { hasFrame: frame !== null, inFrame: tool !== null, before, after,
      sticky: frame !== null ? getComputedStyle(frame).position : null,
      sh: pane.scrollHeight };
  });
  assert.equal(r.hasFrame, true, "the pane grew its sticky frame");
  assert.equal(r.inFrame, true, "the toolbar moved into it");
  assert.equal(r.sticky, "sticky");
  assert.equal(r.before, 8, "at the frame origin before scrolling");
  assert.equal(r.after, 8, "…and still there after — it rides the frame");
  assert.ok(r.sh >= 900, "the pane still scrolls its tall content");
});

await test("dom: a padded pane's pinned child paints where the model puts it, scrolled or not", async () => {
  await open("/dom-padpin");
  const r = await page.evaluate(async () => {
    const pin = window.__app.pane.pin, el = pin.$surface.element;
    const at = () => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y)]; };
    const before = at();
    window.__app.pane.$surface.element.scrollTop = 200;
    await new Promise((res) => setTimeout(res, 250));
    const o = pin.rootOrigin();
    return { before, after: at(), model: [o.x, o.y] };
  });
  assert.deepEqual(r.model, [26, 34], "the model: the pane's origin plus its inset");
  assert.deepEqual(r.before, r.model, "painted there");
  assert.deepEqual(r.after, r.model, "…and still there scrolled");
});

await open("/canvas-page");

await test("canvas: the same page shape — fixed canvas, strut-carried extent, same root default", async () => {
  const r = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const strut = [...document.getElementById("host").children].find((c) => c.tagName === "DIV");
    return { pos: canvas.style.position, ta: getComputedStyle(canvas).touchAction,
      strutH: strut !== undefined ? parseInt(strut.style.height, 10) : -1,
      docH: document.documentElement.scrollHeight };
  });
  assert.equal(r.pos, "fixed", "the canvas rides the viewport");
  assert.equal(r.ta, "manipulation");
  assert.ok(r.strutH >= 3000, `the strut carries the content extent (got ${r.strutH})`);
  assert.ok(r.docH >= 3000, "so the document scrolls");
});

await test("canvas: scrolling the page moves the content but not the ignoreScroll chrome", async () => {
  const r = await page.evaluate(async () => {
    window.scrollTo({ top: 500 });
    await new Promise((res) => setTimeout(res, 350));
    const app = window.__app;
    // the root surface mirrors the window scroll as its pane offset
    return { offset: app.$surface.scrollOffset, scrollY: app.scrollY };
  });
  assert.equal(r.offset, 500, "the root pane offset mirrors the window");
  assert.equal(r.scrollY, 500);
  await page.evaluate(() => window.scrollTo({ top: 0 }));
});

await test("dom: hovered/pressed hit where things PAINT — page scroll, pane scroll, ignoreScroll chrome", async () => {
  const tp = await browser.newPage();
  await tp.goto(`${B}/dom-walk`, { waitUntil: "load", timeout: 30000 });
  await tp.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  const flags = () => tp.evaluate(() => ({
    hd: window.__app.hd, pd: window.__app.pd, hbar: window.__app.hbar, hi: window.__app.hi,
    scrollY: window.scrollY,
  }));
  // Page scrolled: the deep button paints near the viewport top — hover and press it there.
  await tp.evaluate(() => window.scrollTo(0, 800));
  const rect = await tp.evaluate(() => {
    const r = window.__app.deep.$surface.element.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await tp.mouse.move(rect.x, rect.y);
  let f = await flags();
  assert.equal(f.hd, true, `deep hovers at its painted position (scrollY=${f.scrollY})`);
  await tp.mouse.down();
  f = await flags();
  assert.equal(f.pd, true, "and presses there");
  await tp.mouse.up();
  // The fixed bar, same scroll.
  await tp.mouse.move(100, 20);
  f = await flags();
  assert.equal(f.hbar, true, "ignoreScroll chrome hovers at its frame position");
  assert.equal(f.hd, false, "the content view a scroll away does not");
  // A pane-interior view, pane scrolled while the page is too.
  await tp.evaluate(() => {
    window.__app.column.pane.$surface.element.scrollTop = 390;
  });
  const irect = await tp.evaluate(() => {
    const r = window.__app.column.pane.inner.$surface.element.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await tp.mouse.move(irect.x, irect.y);
  f = await flags();
  assert.equal(f.hi, true, "a scrolled pane's content hovers where it paints");
  // viewAt keeps the CONTENT-space contract (the drag pairing) at any scroll.
  const va = await tp.evaluate(() => {
    const app = window.__app;
    return { deep: app.viewAt(140, 930) === app.deep, chrome: app.viewAt(140, 930 - window.scrollY) !== app.deep };
  });
  assert.equal(va.deep, true, "viewAt(contentX, contentY) answers the painted view");
  await tp.close();
});

// ── The scroll-takeover detector: iOS's missing cancel, synthesized ─────────

await open("/dom-takeover");

// The suite's shorthand: press with a given pointer on the element at a
// point (dispatching ON the element, so the router's containment guard sees
// a real pressed target), and scroll the pane by writing scrollTop (Chrome
// then fires the same async scroll event iOS emits during a pan takeover).
const press = (x, y, id, type) => page.evaluate(([px, py, pid, pt]) => {
  const el = document.elementFromPoint(px, py);
  el.dispatchEvent(new PointerEvent("pointerdown", {
    pointerId: pid, pointerType: pt, isPrimary: true,
    clientX: px, clientY: py, button: 0, buttons: 1, bubbles: true,
  }));
}, [x, y, id, type]);
const lift = (x, y, id, type) => page.evaluate(([px, py, pid, pt]) => {
  window.dispatchEvent(new PointerEvent("pointerup", {
    pointerId: pid, pointerType: pt, isPrimary: true,
    clientX: px, clientY: py, bubbles: true,
  }));
}, [x, y, id, type]);
const scrollPane = (top) => page.evaluate((t) => {
  const pane = [...document.querySelectorAll("div")]
    .find((d) => d.clientHeight > 0 && d.scrollHeight > d.clientHeight + 10);
  pane.scrollTop = t;
}, top);
const counters = () => page.evaluate(() => ({
  u: window.__app.upClean, c: window.__app.upCanceled,
  te: window.__app.tEnds, tc: window.__app.tCancels,
}));

await test("takeover: a scroll under a live finger press resolves it as canceled — no pointercancel needed", async () => {
  await press(60, 45, 7, "touch"); // the chip, inside the pane
  await scrollPane(40);
  await page.waitForFunction(() => window.__app.upCanceled === 1, { timeout: 5000 });
  const r = await counters();
  assert.equal(r.c, 1, "the press resolved as the canceled release");
  assert.equal(r.u, 0, "and not as a clean one");
});

await test("takeover: the trailing clean pointerup is swallowed — and only that one", async () => {
  await lift(60, 85, 7, "touch"); // the browser closing its books
  let r = await counters();
  assert.equal(r.u, 0, "no second release from the browser's own up");
  // the swallow is per-gesture: a full tap afterwards delivers normally
  // (pane back to top first — the takeover left the chip scrolled away)
  await scrollPane(0);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await press(60, 45, 8, "touch");
  await lift(60, 45, 8, "touch");
  r = await counters();
  assert.equal(r.u, 1, "the next gesture's release arrives clean");
  assert.equal(r.c, 1, "and cancels nothing");
});

await test("takeover: a mouse drag never competes with scrolling — a mid-drag scroll keeps the capture", async () => {
  await scrollPane(0);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await press(60, 45, 9, "mouse");
  await scrollPane(80);
  await page.waitForFunction(() => {
    const pane = [...document.querySelectorAll("div")].find((d) => d.clientHeight > 0 && d.scrollHeight > d.clientHeight + 10);
    return pane.scrollTop === 80;
  }, { timeout: 5000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  let r = await counters();
  assert.equal(r.c, 1, "the mouse press was not canceled");
  await lift(200, 300, 9, "mouse");
  r = await counters();
  assert.equal(r.u, 2, "the drag's release reached its captor");
});

await test("takeover: containment — another pane's scroll is not this press's takeover", async () => {
  await press(400, 100, 10, "touch"); // mesa, OUTSIDE the pane
  await scrollPane(120);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  let r = await counters();
  assert.equal(r.tc, 0, "the unrelated scroll canceled nothing");
  await lift(400, 100, 10, "touch");
  r = await counters();
  assert.equal(r.te, 1, "the finger's own end arrived");
});

await open("/dom-lock");

await test("full gesture control: the App's touch claim reaches the root — `none`", async () => {
  const ta = await page.evaluate(() => getComputedStyle(document.querySelector("[data-declare-app]")).touchAction);
  assert.equal(ta, "none");
});

await test("full gesture control: focus locks the viewport, blur releases it", async () => {
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="viewport"]')), null, "no meta before focus");
  await page.mouse.click(120, 35); // into the field
  await page.waitForFunction(
    () => (document.querySelector('meta[name="viewport"]')?.content ?? "").includes("maximum-scale=1"),
    { timeout: 5000 });
  await page.mouse.click(500, 300); // outside — tap-to-dismiss blurs
  await page.waitForFunction(() => document.querySelector('meta[name="viewport"]') === null, { timeout: 5000 });
});


await test("TextInput.select: words and numbers place the caret; a held select applies at focus and beats the platform (#22)", async () => {
  await open("/dom-lock");
  const sel = () => page.evaluate(() => {
    const el = document.activeElement;
    return { s: el.selectionStart, e: el.selectionEnd, tag: el.tagName };
  });
  // held BEFORE focus: Tab (a non-pointer focus) delivers the held selection —
  // while a CLICK keeps its clicked caret, by the platform's own ordering
  // (the click caret lands at mouseup, after focus handlers), which is the
  // ranking we want: a deliberate click names a spot.
  await page.evaluate(() => { const f = window.__app.field; f.value = "0123456789"; f.select("start"); });
  await page.keyboard.press("Tab");
  await new Promise((r) => setTimeout(r, 120));
  let g = await sel();
  assert.equal(g.tag, "INPUT", "Tab focused the native field");
  assert.deepEqual([g.s, g.e], [0, 0], "the held select(\"start\") applied at focus");
  // focused: immediate application, every form
  await page.evaluate(() => window.__app.field.select(2, 5));
  g = await sel(); assert.deepEqual([g.s, g.e], [2, 5], "a range");
  await page.evaluate(() => window.__app.field.select("end"));
  g = await sel(); assert.deepEqual([g.s, g.e], [10, 10], "the word form end");
  await page.evaluate(() => window.__app.field.select("all"));
  g = await sel(); assert.deepEqual([g.s, g.e], [0, 10], "select all");
  await page.evaluate(() => window.__app.field.select(3));
  g = await sel(); assert.deepEqual([g.s, g.e], [3, 3], "one number = a caret");
  await page.evaluate(() => window.__app.field.select(-4));
  g = await sel(); assert.deepEqual([g.s, g.e], [0, 0], "clamped low");
  await page.evaluate(() => window.__app.field.select(99));
  g = await sel(); assert.deepEqual([g.s, g.e], [10, 10], "clamped high");
});

// ── DOM: a jump inside a y-scroller never moves it sideways ────────────────

await open("/dom-jump");

await test("scrollIntoView in a scrolls=y pane with overrun width moves y only; an x strip still pins start", async () => {
  const r = await page.evaluate(() => {
    const app = window.__app;
    const pane = app.pane.$surface.element;
    const overran = pane.scrollWidth > pane.clientWidth;
    app.pane.target.scrollIntoView();
    const strip = app.strip.$surface.element;
    app.strip.b.scrollIntoView("start");
    return { overran, top: Math.round(pane.scrollTop), left: Math.round(pane.scrollLeft), stripLeft: Math.round(strip.scrollLeft) };
  });
  assert.equal(r.overran, true, "the fixture's unwrapped line overruns the pane (the trap's precondition)");
  assert.ok(r.top > 0, `the jump moved the pane vertically (scrollTop ${r.top})`);
  assert.equal(r.left, 0, "a y-only scroller was not moved sideways");
  assert.equal(r.stripLeft, 400, "an x scroller's \"start\" jump still pins the leading edge");
});

// scrollIntoView's `inset` is one thing on every backend: the scroller's top
// `inset` px are covered (scroll-margin-top). Venue run 32: DOM made it a top
// margin, canvas took it off the target both ways (a reveal from below landed
// short by it), Mac dropped it.
for (const backend of ["dom", "canvas"]) {
  await open(`/${backend}-jump`);
  await test(`${backend}: scrollIntoView's inset is room above the view, and none below`, async () => {
    const at = (y, align, inset) => page.evaluate(async (y, align, inset) => {
      const app = window.__app, frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      app.pane.scrollTo(y); await frames();
      app.pane.target.scrollIntoView(align, false, inset); await frames(); await frames();
      return Math.round(app.pane.scrollY);
    }, y, align, inset);
    // the target is at 600, 40 tall, in a 200-tall pane that scrolls to 720
    assert.equal(await at(0, "nearest", 50), 440, "from below: its bottom at the pane's foot, the inset adding nothing there");
    assert.equal(await at(720, "nearest", 50), 550, "from above: it lands the inset below the top");
    assert.equal(await at(560, "nearest", 50), 550, "under the covered band: hidden, so revealed");
    assert.equal(await at(560, "nearest", 0), 560, "no inset: in sight, not moved");
    assert.equal(await at(0, "start", 50), 550, "start: the inset below the top");
    assert.equal(await at(0, "start", 0), 600, "start with no inset after one: the top (the earlier inset is not kept)");
  });
}

// ── DOM: the `userScrolling` fact holds through a momentum wheel stream ─────────

await open("/dom-wheel");
await settled(page);   // the page at rest before timing a wheel stream against its frames

await test("a momentum-shaped wheel stream keeps `userScrolling` true until 160 ms of quiet, then false", async () => {
  const cdp = await page.createCDPSession();
  const geo = await page.evaluate(() => { const p = window.__app.pane; const r = p.rootBounds(); window.__seen = []; return { x: r.x + r.width / 2, y: r.y + r.height / 2, y0: p.scrollY }; });
  let delta = 60, gap = 16; const during = [];
  for (let i = 0; i < 16; i++) {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: geo.x, y: geo.y, deltaX: 0, deltaY: -delta });
    await new Promise((r) => setTimeout(r, gap));
    during.push(await page.evaluate(() => window.__app.pane.userScrolling));   // sampled BETWEEN events, where scrollend already fired
    delta = Math.max(2, delta * 0.85); gap = Math.min(120, gap * 1.15);
  }
  const moved = await page.evaluate(() => window.__app.pane.scrollY);
  assert.ok(moved < geo.y0 - 100, `the wheel moved the pane (${geo.y0} → ${moved})`);
  assert.equal(during.filter(Boolean).length, during.length, `scrolling stayed true between every pair of wheel events (${during.filter(Boolean).length}/${during.length}: ${during.map(Number).join("")})`);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await page.evaluate(() => window.__app.pane.userScrolling), false, "and fell false once the stream went quiet");
  await cdp.detach();
});

// A finger is down: whatever moves the pane is the user's scroll — a program
// write landing in the same moment (a correction, a settle) must not claim
// the stream, or the finger's scroll and its momentum pass for the program's
// and `userScrolling` never comes on (iOS: a windowed list then corrected
// against the flick, every frame).
await test("under a finger, a program write does not claim the scroll: `userScrolling` comes on", async () => {
  await new Promise((r) => setTimeout(r, 400));
  const r = await page.evaluate(async () => {
    const pane = window.__app.pane, el = pane.$surface.element;
    const touch = (type, n) => el.dispatchEvent(new TouchEvent(type, { touches: n ? [new Touch({ identifier: 1, target: el, clientX: 10, clientY: 10 })] : [], bubbles: true }));
    const before = pane.userScrolling;
    touch("touchstart", 1);
    pane.$surface.scrollToY(Math.max(0, el.scrollTop - 30));   // the program moves it — marks its motion
    el.scrollTop = Math.max(0, el.scrollTop - 50);              // and the finger's scroll arrives
    await new Promise((f) => setTimeout(f, 30));
    const during = pane.userScrolling;
    touch("touchend", 0);
    return { before, during };
  });
  assert.equal(r.before, false, "at rest before the touch");
  assert.equal(r.during, true, "the finger's scroll is the user's, the program's write notwithstanding");
});

// The element a touch began on can leave the page under the finger (a press
// that changes the screen); its end goes to that element, out of the page, and
// never reaches the scroller. The scroll still ends when the finger lifts.
await test("a touch whose element leaves the page under the finger still ends: `userScrolling` falls", async () => {
  await new Promise((r) => setTimeout(r, 400));
  const r = await page.evaluate(async () => {
    const pane = window.__app.pane, el = pane.$surface.element;
    const leaf = el.appendChild(document.createElement("div"));
    const touch = (type, n) => leaf.dispatchEvent(new TouchEvent(type, { touches: n ? [new Touch({ identifier: 2, target: leaf, clientX: 10, clientY: 10 })] : [], bubbles: true }));
    touch("touchstart", 1);
    el.scrollTop = Math.max(0, el.scrollTop - 50);
    await new Promise((f) => setTimeout(f, 30));
    const during = pane.userScrolling;
    leaf.remove();
    touch("touchend", 0);
    el.dispatchEvent(new Event("scrollend"));
    return { during, after: pane.userScrolling };
  });
  assert.equal(r.during, true, "the finger's scroll is the user's");
  assert.equal(r.after, false, "and over once the finger lifts and the scroll has ended");
});

// ── DRAG HANDOFF: a press on a control inside a drag claimant ──────────────
// A press that stays put is the control's; one that travels is the drag of the
// nearest view that claims it (input.ts DRAG HANDOFF). Fingers through the real
// touch pipeline, the mouse through the real mouse; both renderers.

{
  const tp = await browser.newPage();
  await tp.setViewport({ width: 640, height: 400, hasTouch: true, isMobile: true });
  const mp = await browser.newPage();
  await mp.setViewport({ width: 640, height: 400 });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const centre = (pg, path) => pg.evaluate((p) => {
    let v = window.__app; for (const k of p.split(".")) v = v[k];
    const b = v.rootBounds(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }, path);
  const read = (pg) => pg.evaluate(() => { const a = window.__app; return { taps: a.taps, panX: Math.round(a.panX), slider: a.surface.slider.value, page: a.deck.page, held: a.held, holdDragged: Math.round(a.holdDragged) }; });
  const finger = async (pg, at, dx, dy, holdMs = 0) => {
    const cdp = await pg.createCDPSession();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
    if (holdMs > 0) await sleep(holdMs);
    for (let i = 1; i <= 10; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x + dx * i / 10, y: at.y + dy * i / 10 }] });
      await sleep(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
    await sleep(60);
  };
  const mouse = async (pg, at, dx, dy) => {
    await pg.mouse.move(at.x, at.y); await pg.mouse.down();
    await pg.mouse.move(at.x + dx, at.y + dy, { steps: 10 }); await pg.mouse.up();
    await sleep(60);
  };
  const load = async (pg, route) => {
    await pg.bringToFront();   // a page behind another gets no animation frames
    await pg.goto(`${B}${route}`, { waitUntil: "load", timeout: 30000 });
    await pg.waitForFunction(() => window.__rendered === true, { timeout: 15000 });
  };

  for (const r of ["dom", "canvas"]) {
    await test(`${r}: a finger that stays on a control inside a drag claimant presses it; one that travels drags the claimant`, async () => {
      await load(tp, `/${r}-handoff`);
      const at = await centre(tp, "surface.tap");
      await finger(tp, at, 3, 0);
      assert.deepEqual(await read(tp).then(({ taps, panX }) => ({ taps, panX })), { taps: 1, panX: 0 }, "a tap is the Button's");
      await finger(tp, at, -100, 0);
      assert.deepEqual(await read(tp).then(({ taps, panX }) => ({ taps, panX })), { taps: 1, panX: -100 }, "a drag from the Button moves the surface, measured from where it landed, and clicks nothing");
    });

    await test(`${r}: a control that claims a drag itself keeps it (a Slider on a pan surface)`, async () => {
      await load(tp, `/${r}-handoff`);
      const b = await tp.evaluate(() => { const s = window.__app.surface.slider.rootBounds(); return { x: s.x + 10, y: s.y + s.height / 2 }; });
      await finger(tp, b, 120, 0);
      const s = await read(tp);
      assert.ok(s.slider > 0, `the Slider moved (value ${s.slider})`);
      assert.equal(s.panX, 0, "the surface did not");
    });

    await test(`${r}: a Carousel turns from a Button on its page sideways, and not on a vertical travel`, async () => {
      await load(tp, `/${r}-handoff`);
      const at = await centre(tp, "deck._track.childViews.0.b");
      await finger(tp, at, 0, 60);
      await sleep(400);
      assert.equal((await read(tp)).page, 0, "travel across the Carousel's axis is not its");
      await finger(tp, at, -200, 0);
      await sleep(800);
      const s = await read(tp);
      assert.deepEqual({ page: s.page, taps: s.taps }, { page: 1, taps: 0 }, "a sideways swipe from the Button turns the page and clicks nothing");
    });

    await test(`${r}: a view that drags from a hold takes a press on its control at the hold, not before`, async () => {
      await load(tp, `/${r}-handoff`);
      const at = await centre(tp, "board.card");
      await finger(tp, at, 50, 0);
      assert.equal((await read(tp)).holdDragged, 0, "a quick travel is not the board's drag");
      await finger(tp, at, 50, 0, 650);
      const s = await read(tp);
      assert.deepEqual({ held: s.held, holdDragged: s.holdDragged, taps: s.taps }, { held: 1, holdDragged: 50, taps: 0 }, "after the hold the board drags, from where the finger landed");
    });

    await test(`${r}: a mouse drags a view that drags from a hold as soon as it leaves the control — no hold`, async () => {
      await load(mp, `/${r}-handoff`);
      const at = await centre(mp, "board.card");
      await mouse(mp, at, 120, 0);
      const s = await read(mp);
      assert.deepEqual({ holdDragged: s.holdDragged, taps: s.taps }, { holdDragged: 120, taps: 0 }, "the hold is a finger's rule: a mouse never competes with a scroll");
    });

    // A press is a click or a drag, never both (docs/system-design/drag.md R2,
    // R5): within the threshold it is the Button's click; past it — inside the
    // Button or out — it is the surface's drag, and no click.
    await test(`${r}: a mouse press on a control is its click until it wanders, then the claimant's drag`, async () => {
      await load(mp, `/${r}-handoff`);
      const at = await centre(mp, "surface.tap");
      await mouse(mp, at, 3, 0);
      assert.deepEqual(await read(mp).then(({ taps, panX }) => ({ taps, panX })), { taps: 1, panX: 0 }, "a press within the threshold is the Button's click");
      await mouse(mp, at, 30, 0);
      assert.deepEqual(await read(mp).then(({ taps, panX }) => ({ taps, panX })), { taps: 1, panX: 30 }, "travel past it, inside the Button, drags the surface and clicks nothing");
      await mouse(mp, at, -100, 0);
      assert.equal((await read(mp)).panX, -70, "and so does travel out of it");
    });
  }
  await tp.close();
  await mp.close();
}

await open("/canvas-panes");

await test("canvas: a pane inside a drag view keeps its own axis — a vertical swipe scrolls the pane", async () => {
  const r = await page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    const swipe = async (x, y, dx, dy) => {
      const t = (px, py) => new Touch({ identifier: 3, target: canvas, clientX: px, clientY: py });
      canvas.dispatchEvent(new TouchEvent("touchstart", { touches: [t(x, y)], changedTouches: [t(x, y)], bubbles: true, cancelable: true }));
      let prevented = false;
      for (let i = 1; i <= 8; i++) {
        const m = t(x + dx * i / 8, y + dy * i / 8);
        prevented = !canvas.dispatchEvent(new TouchEvent("touchmove", { touches: [m], changedTouches: [m], bubbles: true, cancelable: true })) || prevented;
        await new Promise((r) => setTimeout(r, 16));
      }
      const e = t(x + dx, y + dy);
      canvas.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [e], bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      return prevented;
    };
    const pane = window.__app.owner.pane;
    await swipe(100, 180, 0, -120);
    return { scrolled: pane.scrollY };
  });
  assert.ok(r.scrolled > 0, `the pane scrolled (${r.scrolled})`);
});

await test("canvas: an x-claimed row in a y pane — a vertical swipe scrolls the pane, a horizontal one is the row's", async () => {
  const r = await page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    const list = window.__app.list;
    const swipe = async (x, y, dx, dy) => {
      const t = (px, py) => new Touch({ identifier: 4, target: canvas, clientX: px, clientY: py });
      canvas.dispatchEvent(new TouchEvent("touchstart", { touches: [t(x, y)], changedTouches: [t(x, y)], bubbles: true, cancelable: true }));
      let prevented = false;
      for (let i = 1; i <= 8; i++) {
        const m = t(x + dx * i / 8, y + dy * i / 8);
        prevented = !canvas.dispatchEvent(new TouchEvent("touchmove", { touches: [m], changedTouches: [m], bubbles: true, cancelable: true })) || prevented;
        await new Promise((r) => setTimeout(r, 16));
      }
      const e = t(x + dx, y + dy);
      canvas.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [e], bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      return prevented;
    };
    const across = await swipe(250, 30, 80, 0);
    const acrossScroll = list.scrollY;
    await swipe(250, 40, 0, -120);
    return { across, acrossScroll, alongScroll: list.scrollY };
  });
  assert.equal(r.across, true, "the horizontal swipe is the row's (the page may not pan it)");
  assert.equal(r.acrossScroll, 0, "and the pane did not scroll");
  assert.ok(r.alongScroll > 0, `the vertical swipe scrolled the pane (${r.alongScroll})`);
});

await browser.close();
server.close();
summarize("gesture");
