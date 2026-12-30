// engine/input — pointer events into a view's handlers, and the pointer facts a view reads.
//
// The renderer's router (dom-backend.ts, input.ts) decides which view an event is for — the nearest
// up the hit chain that takes it — and calls that view's SINK. A view has a sink when it TAKES THE
// POINTER: its template declares a pointer handler (`onClick`, `onPointerDown`, …), or its rules
// read `hovered` or `pressed` (a Button's look does), so it hears the pointer come and go.
//
// A sink call becomes the handler's call, as main's view.ts inputSink makes it: one plain event
// argument with the point in the view's own frame (`x`, `y`) and the root's (`rootX`, `rootY`), the
// modifiers held, and what the kind of event carries; then the settle. A disabled view (a library
// Control's `disabled`) takes no click.
//
// THE POINTER FACTS. `hovered` and `pressed` are main's (interaction.ts): one rule per program reads
// the App's pointer facts (`pointerX`, `pointerY`, `pointerDown`, `pointerHovering`: page.ts feeds
// them) and walks the views under the point, its geometry tracked — so a view that moves, scrolls or
// arrives under a resting pointer is hovered, as on the object model.
//
// As on main: the point is local through the view's whole transform (interaction.ts rootToLocal); a
// drag's deltas count its parent's scale and the scrolling under it, near a scroller's edge it
// scrolls that and hears `onDrag` again each frame (drag-autoscroll.ts), and the dragged view counts
// in its parent's size at the place it was picked up until the release (extent.ts holdHome); a
// view with a tooltip reports the pointer coming and going to the Tooltips service; a click carried
// to a view the layout moved from under a still pointer lands while the view is shown, said once.
//
// NOT YET CARRIED: a scroller's own drag and wheel (the renderer's scroll process takes them).
import { originWanted, noteOrigin, settleIfIdle } from "../reactive.js";
import { POINTER_TYPES } from "../backend.js";
import { handlerName } from "../handlers.js";
import { modifiersNow } from "../modifiers.js";
import { inPointer, fingerPressUndecided, onFingerTap, handOnHold } from "../pointer-dispatch.js";
import { EXIT_SEAMS, tmplOf, parentOf, rootOf, alive, onForget, forgetIn, forgetAt, side, ownCell, disownCell } from "./store.js";
import { RD } from "./host.js";
import { value, num, read } from "./values.js";
import { callHandler, objectOf, provideTakesPointer, provideInputSink } from "./objects.js";
import { maySet } from "./template.js";
import { nodeLabel } from "../view-facts.js";
import { readHovered, readPressed, rootToLocal, interactionCells } from "../interaction.js";
import { dragStarted, dragDeltas, dragMoved, dragEnded } from "../drag-autoscroll.js";
import { VelocityTracker, gestureBegan, gestureEnded } from "../velocity.js";
import { sharedClock } from "../animate.js";
import { Tooltips } from "../tooltips.js";
import { shown } from "./host.js";
import { holdHome } from "./extent.js";
const POINTER_HANDLERS = POINTER_TYPES.map(handlerName);
/** Does a view made from `t` take the pointer: a pointer handler, or what takes it as a handler does
 *  (main's $takesPointer): a link (a click follows it), a scroll axis (the wheel and the finger move
 *  it), a tooltip, a view that can be focused. Reading its own `hovered` or `pressed` does not: those
 *  facts come from the hit walk (interaction.ts), and a press passes such a view by, as on main. */
const TAKES = new WeakMap();
/** Does `t` scroll: its own value, else its class's (an App's page scrolls by default)? */
export const scrollsAxis = (t) => { const v = "scrolls" in t.values ? t.values.scrolls : t.cls.attrs.scrolls?.def; return (v != null && v !== "none") || t.rules.some((r) => r.attr === "scrolls"); };
export function takesPointer(t) {
    let x = TAKES.get(t);
    if (x === undefined) {
        // (a link, a tooltip or a scroll axis takes it while there is one: takesPointerNow, read at the time)
        x = POINTER_HANDLERS.some((n) => t.handlers.has(n)) || t.written.has("link")
            || t.values.focusable === true || t.rules.some((r) => r.attr === "focusable");
        TAKES.set(t, x);
    }
    return x;
}
provideTakesPointer(takesPointerNow);
provideInputSink(sinkOf);
/** Do `t`'s handlers claim something of the platform before their first event: the wheel, a drag, a
 *  hold, a touch (a finger's gesture is decided at touchdown)? */
const CLAIMS = new WeakMap();
export function claimsPlatform(t) {
    let c = CLAIMS.get(t);
    if (c === undefined) {
        const w = wantsOf(t);
        // (a pinch too: a finger's gesture is decided at touchdown, so a view that takes two fingers says
        // so before the first one lands, or the page zooms instead)
        CLAIMS.set(t, (c = w.wantsWheel === true || w.wantsDrag === true || w.wantsHold === true || w.wantsTouch === true || w.wantsPinch === true));
    }
    return c;
}
/** What `t`'s handlers claim of the platform (backend.ts InputWants). */
export function wantsOf(t) {
    const has = (n) => t.handlers.has(n);
    const pinches = has("onPinchStart") || has("onPinch") || has("onPinchEnd");
    const devices = String(t.values.pinchDevices ?? t.cls.attrs.pinchDevices?.def ?? "all");
    return {
        wantsDoubleClick: has("onDoubleClick"), wantsHold: has("onHold"),
        // (the raw touch family owns every finger; the recognized pinch family claims two, leaving one
        // finger's pan to the page: main's TOUCH_TYPES / PINCH_TYPES)
        wantsTouch: has("onTouchStart") || has("onTouchMove") || has("onTouchEnd") || has("onTouchCancel"),
        // which devices' pinch it takes (`pinchDevices`): a touch screen's two fingers, a trackpad's
        // pinch as a pinch (trackpad-pinch.ts), or both
        wantsPinch: pinches && devices !== "trackpad",
        wantsTrackpadPinch: pinches && devices !== "touch",
        wantsDrag: has("onDragStart") || has("onDrag") || has("onDragEnd"), wantsMove: has("onPointerMove"),
        takesClicks: has("onClick") || has("onDoubleClick") || has("onHold") || t.written.has("link"),
        // (the axis a drag claims: `claim = x | y` leaves the other to the enclosing regime)
        claimAxis: t.values.claim ?? "both", wantsWheel: has("onWheel"),
        wantsContext: has("onContextMenu"),
    };
}
// ── the facts ────────────────────────────────────────────────────────────────────────────────
/** A disabled view is never hovered or pressed (a library Control's `disabled`), and one that is flashing is
 *  pressed (its `flash`, a key's press). Read as a rule reads them, so what shows either follows both. */
const says = (h, name) => tmplOf[h].cls.attrs[name] !== undefined && read(h, name) === true;
// (main's View.hovered / View.pressed, over the same driver)
export function hoveredOf(h) { ownFacts(h); return !says(h, "disabled") && readHovered(objectOf(h)); }
export function pressedOf(h) { ownFacts(h); return (!says(h, "disabled") && readPressed(objectOf(h))) || says(h, "flash"); }
/** A view's `hovered` and `pressed` cells are its own (store.ts ownCell, as its focus cell is): the
 *  tools name what a rule read by them. */
const FACT_CELLS = new Map();
function ownFacts(h) {
    if (FACT_CELLS.has(h))
        return;
    const ids = interactionCells(objectOf(h)).map((c) => c.cellId());
    for (const c of ids)
        ownCell(c, h);
    FACT_CELLS.set(h, ids);
}
onForget((h) => { const ids = FACT_CELLS.get(h); if (ids === undefined)
    return; for (const c of ids)
    disownCell(c); FACT_CELLS.delete(h); });
// ── the sink ─────────────────────────────────────────────────────────────────────────────────
/** Does `h` scroll now: what it holds, for a view that may be given an axis at all. */
function scrollsNow(h, t) {
    const sd = side[h];
    return (maySet(t, "scrolls") || (t.cls.attrs.scrolls?.def ?? "none") !== "none" || (sd != null && "scrolls" in sd)) && String(value(h, "scrolls") ?? "none") !== "none";
}
/** Does `h` take the pointer now: what its template declares, or a scroll axis, a link or a tooltip it holds now
 *  (main's $takesPointer, read at the time). */
export function takesPointerNow(h) {
    const t = tmplOf[h];
    if (t === undefined)
        return false;
    if (takesPointer(t) || scrollsNow(h, t))
        return true;
    // (a link or a tip its template gives, by a rule or a State; else only what was written to it)
    if (!maySet(t, "link") && !maySet(t, "tooltipLabel")) {
        const sd = side[h];
        if (sd === null || sd === undefined || (!("link" in sd) && !("tooltipLabel" in sd)))
            return false;
    }
    return String(value(h, "link") ?? "") !== "" || String(value(h, "tooltipLabel") ?? "") !== "";
}
/** `h`'s input wired again: a scroll axis, a link or a tooltip given or taken away after it was shown (main's
 *  $rewireInput). */
export function rewireInput(h) {
    if (!shown(h))
        return;
    const t = tmplOf[h], w = wantsOf(t);
    RD.setInput(h, takesPointerNow(h) ? sinkOf(h) : null, { ...w, takesClicks: w.takesClicks === true || String(value(h, "link") ?? "") !== "" });
}
/** The point an event lands at in `h`'s own frame; a point no inverse reaches (a view scaled to
 *  nothing) answers the last good one. */
const LAST_LOCAL = [];
function localPoint(h, x, y) {
    const [lx, ly] = rootToLocal(objectOf(h), x, y);
    if (!Number.isFinite(lx) || !Number.isFinite(ly) || Math.abs(lx) >= 1e9 || Math.abs(ly) >= 1e9)
        return LAST_LOCAL[h] ?? [0, 0];
    return (LAST_LOCAL[h] = [lx, ly]);
}
/** The box `h` had at a press, kept until its drag moves it (then it is held there). */
const PRESS_HOME = [];
const boxOf = (h) => ({ x: num(h, "x"), y: num(h, "y"), width: num(h, "width"), height: num(h, "height") });
/** A linked view whose follow is another's (a rich text's run: its `onLink`, else the App's) — given
 *  by what made it; any other linked view follows through the App. */
const FOLLOW = new Map();
export function followThrough(h, f) { FOLLOW.set(h, f); }
/** Said once per view: a press carried to it after the layout moved it from under a still pointer. */
const CARRIED = new Set();
forgetIn(CARRIED, FOLLOW);
forgetAt(LAST_LOCAL, PRESS_HOME);
/** The view a drag is under way on, with its drag's last point: gone before the release — its record left
 *  the list, its view was let go — its drag is over, canceled, and its handler hears so while it is
 *  still there to hear. (Set for a drag's life alone: a view let go asks nothing else.) */
function dragGoing(h, x, y, extra) {
    EXIT_SEAMS.dragged = (g) => {
        for (let n = h; n !== g; n = parentOf[n])
            if (n < 0)
                return;
        EXIT_SEAMS.dragged = null;
        sinkOf(h)("dragEnd", x, y, { ...extra, canceled: true });
    };
}
/** A link a click on `h` follows, ready to follow: in the program (App.followLink, or the view's own
 *  way, FOLLOW) — but a modified click on a real anchor is the browser's (a new tab, a window), not
 *  this page's too. Null: nothing to follow. */
function linkToFollow(h) {
    const link = String(value(h, "link") ?? "");
    if (link === "")
        return null;
    const m = modifiersNow();
    if ((m.meta || m.ctrl || m.shift || m.alt) && RD.hasNativeLink?.(h) === true)
        return null;
    const via = FOLLOW.get(h);
    if (via !== undefined)
        return () => via(link);
    const app = objectOf(rootOf(h));
    const replace = value(h, "replace") === true;
    return () => app.followLink?.(link, replace);
}
/** The sink for `h`: its handler, with one plain event argument, then the settle. */
export function sinkOf(h) {
    return (type, x, y, extra) => inPointer(() => {
        if (!alive(h))
            return;
        if (type === "click" && says(h, "disabled"))
            return;
        // a click carried to the view pressed (the pointer stayed put; the layout moved the view) lands
        // only while it is shown, and the jump is said once
        if (type === "click" && extra?.carried === true) {
            for (let n = h; n >= 0; n = parentOf[n])
                if (value(n, "visible") === false)
                    return;
            if (!CARRIED.has(h)) {
                CARRIED.add(h);
                console.warn(`[Declare] ${tmplOf[h].cls.name} moved while pressed (the layout changed during the press, often a field losing focus); the press was carried to it — keep a pressed control in place`);
            }
        }
        const o = objectOf(h);
        if (String(value(h, "tooltipLabel") ?? "") !== "") {
            if (type === "pointerOver")
                Tooltips.over(o);
            else if (type === "pointerOut")
                Tooltips.out(o);
            else if (type === "pointerDown")
                Tooltips.hide();
        }
        // a drag or a pinch is a gesture: a motion a hand holds (Spring.hold) stays held until it ends
        if (type === "dragStart") {
            PRESS_HOME[h] = boxOf(h);
            dragStarted(o);
            gestureBegan("drag");
        }
        else if (type === "pinchStart")
            gestureBegan("pinch");
        else if (type === "drag")
            holdHome(h, PRESS_HOME[h] ?? boxOf(h));
        if (type === "dragEnd")
            EXIT_SEAMS.dragged = null;
        else if (type === "dragStart" || type === "drag")
            dragGoing(h, x, y, extra);
        const t = tmplOf[h];
        const handler = t.handlers.get(handlerName(type));
        // (the turn it opens is the handler's, to a profile or a trace: `onClick on app.go`)
        if (handler !== undefined && originWanted())
            noteOrigin(`${handlerName(type)} on ${nodeLabel(o)}`, o);
        const dragging = type === "drag" || type === "dragStart" || type === "dragEnd";
        const fire = (kind, px, py, more) => {
            const m = t.handlers.get(handlerName(kind));
            if (m === undefined || !alive(h))
                return undefined;
            let lx, ly, rootX = px, rootY = py;
            if (kind === "wheel") {
                lx = px;
                ly = py;
                rootX = typeof more?.rootX === "number" ? more.rootX : px;
                rootY = typeof more?.rootY === "number" ? more.rootY : py;
            }
            else
                [lx, ly] = localPoint(h, px, py);
            // (what kind of pointer sent it: the one the person is using, as the page knows it)
            const pointerType = String(value(rootOf(h), "lastPointerType") ?? "mouse");
            return callHandler(m, h, [{ deltaX: 0, deltaY: 0, pointerType, ...modifiersNow(), ...more, x: lx, y: ly, rootX, rootY }]);
        };
        // A control that drops a menu opens it as a mouse presses it, and on a finger's tap: a finger
        // landing on it may be starting a scroll, so its pointer-down waits for the tap
        // (pointer-dispatch.ts) and runs just ahead of the click, as a mouse's does
        // A CLICK FOLLOWS THE LINK THE VIEW HAD WHEN IT WAS CLICKED, as a page's anchor does: read before
        // its handler runs, since the handler may take the view down or unbind it (a pick that closes its
        // list empties the rows' data before they go). A program that rewrites or vetoes the navigation
        // does it in onFollowLink.
        const follow = type === "click" ? linkToFollow(h) : null;
        if (type === "pointerDown" && fingerPressUndecided() && value(h, "menu") != null)
            onFingerTap(() => inPointer(() => fire(type, x, y, extra)));
        else {
            const r = fire(type, x, y, dragging ? dragDeltas(o, extra, type)
                : type === "pinch" || type === "pinchStart" || type === "pinchEnd" ? pinchSpeed(type, extra) : extra);
            // a hold handler that returns false hands the press on: its release taps (pointer-dispatch.ts)
            if (type === "hold" && r === false)
                handOnHold();
        }
        if (type === "drag")
            dragMoved(o, x, y, extra, (x2, y2, e2) => { fire("drag", x2, y2, dragDeltas(o, e2, "drag")); settleIfIdle(); });
        else if (type === "dragEnd") {
            dragEnded();
            PRESS_HOME[h] = undefined;
            holdHome(h, null);
            gestureEnded("drag");
        }
        else if (type === "pinchEnd")
            gestureEnded("pinch");
        follow?.();
        settleIfIdle();
    });
}
/** A pinch's speed: how fast its scale is changing, per second, from the same estimate a drag's
 *  speed comes from (velocity.ts), so a pinch let go hands its speed to what follows. */
const pinchHand = new VelocityTracker();
function pinchSpeed(type, extra) {
    const scale = typeof extra?.scale === "number" ? extra.scale : 1;
    const now = sharedClock.now();
    if (type === "pinchStart")
        pinchHand.reset();
    pinchHand.add(now, scale);
    return { ...extra, scaleVelocity: pinchHand.velocity(now).x };
}
//# sourceMappingURL=input.js.map