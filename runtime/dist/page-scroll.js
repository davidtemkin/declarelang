// The page's own geometry and scrolling, apart from the DOM renderer: where a client point
// falls in an element (through any transform Declare put on its chain), and the watch that
// tells a person's scrolling from a program's. Both renderers on the DOM use them (dom-backend,
// the kernel-first core's page), and the page boot (boot.ts) wires the page's scroll with them.
import { unproject } from "./projective.js";
import { apply as applyAffine, invert as invertAffine } from "./affine.js";
import { platformTimeout, clearPlatformTimeout } from "./platform-time.js";
import { fingerHeldByDrag } from "./input.js";
import { dragScrolling } from "./drag-autoscroll.js";
/** Every live Declare transform on an element (dom-backend writes them), and how many there are:
 *  none — almost every app, almost all the time — is the untouched fast path. */
export const TRANSFORMS = new WeakMap();
export const TX = { live: 0 };
/** Is any live declare transform on el's ancestor chain (self included)? */
export function declareTransformed(el) {
    if (TX.live === 0)
        return false;
    for (let a = el; a !== null; a = a.parentElement) {
        if (TRANSFORMS.has(a))
            return true;
    }
    return false;
}
/** Client point → el's view-local (pre-transform layout) coordinates.
 *  Exported for the embedded-app environment wiring (boot.ts): an island's
 *  box-relative pointer must come through the same inversion, or a child app
 *  inside a transformed host subtree hears skewed coordinates. */
export function localPoint(el, cx, cy) {
    if (declareTransformed(el))
        return throughTransforms(el, cx, cy);
    const r = el.getBoundingClientRect();
    return { x: cx - r.left, y: cy - r.top };
}
export function throughTransforms(el, cx, cy) {
    const op = el.offsetParent;
    let x, y;
    if (op instanceof HTMLElement) {
        // op's local space first (recursion bottoms out at the first hop with a
        // clean chain, where the rect is honest), then across the layout offset:
        // offsetLeft is unscrolled layout, so the scroll rejoins here.
        const p = localPoint(op, cx, cy);
        x = p.x - op.clientLeft + op.scrollLeft - el.offsetLeft;
        y = p.y - op.clientTop + op.scrollTop - el.offsetTop;
    }
    else {
        // No offsetParent (fixed against the viewport): a transformed ancestor
        // would itself be a containing block, so the chain above is clean and the
        // rect is honest.
        const r = el.getBoundingClientRect();
        x = cx - r.left;
        y = cy - r.top;
    }
    const t = TRANSFORMS.get(el);
    if (t !== undefined) {
        // Forward is TRANSLATE-then-the-matrix (about the pivot, folded into the
        // matrix — affine.ts): a transformed box carries its position in the
        // transform (setX/setY pin left/top to 0), so the layout offset subtracted
        // above is 0 and the translation is undone HERE, then the matrix inverse.
        // A view out of its plane unprojects instead (projective.ts) — its
        // homography carries the position too.
        if (t.h !== undefined)
            [x, y] = unproject(t.h, x, y);
        else
            [x, y] = applyAffine(invertAffine(t.m), x - t.tx, y - t.ty);
    }
    return { x, y };
}
export function watchScrolling(target, report) {
    const WHEEL_QUIET = 160, QUIET = 160, BACKSTOP = 3000;
    const endsItself = "onscrollend" in target;
    let active = false, touches = 0, wheelLast = -1e9, held = false;
    let program = false, byTouch = false;
    // A FINGER: while one is down, whatever moves the scroller is the user's (the
    // browser may scroll before the page hears a touchmove). Past the lift, only
    // one that TRAVELLED may still be scrolling it — the first frames of a fling;
    // a tap's lift is not a scroll, and what moves after it (the page clamping as
    // the tap's change shrinks it) is not the user's.
    let moved = false, liftLast = -1e9, movedLast = false;
    const LIFT_GRACE = 250;
    let programTimer;
    const programEnds = () => { program = false; if (programTimer !== undefined) {
        clearPlatformTimeout(programTimer);
        programTimer = undefined;
    } };
    let timer;
    const arm = (ms) => { if (timer !== undefined)
        clearPlatformTimeout(timer); timer = platformTimeout(settle, ms); };
    const settle = () => {
        if (timer !== undefined) {
            clearPlatformTimeout(timer);
            timer = undefined;
        }
        if (touches > 0 || held)
            return; // a finger, or a hand on the scrollbar: the release settles
        const since = performance.now() - wheelLast;
        if (since < WHEEL_QUIET) {
            arm(WHEEL_QUIET - since);
            return;
        }
        if (active) {
            active = false;
            byTouch = false;
            report(false);
        }
    };
    const live = () => {
        if (!active) {
            byTouch = touches > 0;
            active = true;
            report(true);
        }
        const wheel = performance.now() - wheelLast < WHEEL_QUIET;
        arm(endsItself && !wheel ? BACKSTOP : QUIET);
    };
    // THE USER'S HAND: a scroll is the user's only while a hand can be driving
    // it — a finger that moved (or just lifted from moving), a wheel, a key, the
    // scrollbar. Everything else that moves the offset is not a scroll the user
    // is making, and marking it live would hold every program request until the
    // backstop: the ENGINE'S CLAMP (content shrinking under the offset moves it
    // to the new end, with no `scrollend`), the browser bringing a focused field
    // into view, scroll anchoring. The page's scroller is the window, so this is
    // decided by the hand, not by measuring the element.
    // A key is a hand on the scroller only when it scrolls: the arrows, the page
    // keys, Home/End and Space — and not while a text field takes them. Typing a
    // name is not scrolling the page.
    let keyLast = -1e9;
    const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "]);
    const onKey = (e) => {
        const k = e, t = k.target;
        if (!SCROLL_KEYS.has(k.key))
            return;
        if (t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT"))
            return;
        keyLast = performance.now();
    };
    const handOn = () => {
        const now = performance.now();
        return touches > 0 || (movedLast && now - liftLast < LIFT_GRACE) || held
            || now - wheelLast < WHEEL_QUIET || now - keyLast < 1000;
    };
    // During the user's scroll (momentum after the lift, no hand on it any more)
    // a clamp still ends nothing: it is not the user's motion, so it re-arms
    // nothing either. Read from the scroller's own range, the window's included.
    const range = () => target instanceof HTMLElement
        ? { h: target.scrollHeight, box: target.clientHeight, top: target.scrollTop }
        : { h: document.documentElement.scrollHeight, box: document.documentElement.clientHeight, top: window.scrollY };
    let last = range();
    const clamped = () => {
        const r = range(), was = last.h - last.box;
        last = r;
        if (handOn())
            return false;
        return r.h - r.box < was - 0.5 && r.top >= r.h - r.box - 1;
    };
    // A finger the program's drag holds is not scrolling anything: what moves the
    // scroller under it is the program's (a drag's edge scrolling) — counted as the
    // user's, it held every request, the edge scrolling's own, until the drag ended.
    const dragHolds = () => dragScrolling() || fingerHeldByDrag();
    const onScroll = () => {
        if (touches > 0 && dragHolds()) {
            last = range();
            return;
        }
        if (touches > 0)
            programEnds(); // a finger is down: whatever moved, the user did
        if (program) {
            // the program's own motion: not the user's scroll. Without scrollend a
            // quiet spell ends the mark (the motion has stopped).
            if (!endsItself) {
                if (programTimer !== undefined)
                    clearPlatformTimeout(programTimer);
                programTimer = platformTimeout(programEnds, QUIET);
            }
            last = range();
            return;
        }
        if (clamped())
            return;
        if (!active && !handOn())
            return; // no hand on it: moved, not scrolled by the user
        live();
    };
    // A wheel a view has claimed (onWheel, a trackpad pinch on a chart) moves
    // nothing here: it is that view's gesture, not the user scrolling this pane.
    const onWheel = (e) => { if (e.defaultPrevented)
        return; programEnds(); wheelLast = performance.now(); live(); };
    const onTouch = (e) => {
        programEnds();
        touches = e.touches?.length ?? 0;
        if (e.type === "touchstart") {
            if (touches === 1)
                moved = false;
            followTouch(e.target);
        }
        if (e.type === "touchmove")
            moved = true;
        if (touches === 0 && e.type !== "touchmove") {
            liftLast = performance.now();
            movedLast = moved;
            moved = false;
        }
        if (touches === 0 && active)
            arm(endsItself ? BACKSTOP : QUIET);
    };
    // A touch's later events go to the element it began on, wherever that element
    // is by then. When a screen change takes it out of the page under the finger,
    // its end never reaches this target, and a finger would stay down here for
    // good, holding every program scroll; so the end is heard on that element too.
    const followTouch = (el) => {
        if (!(el instanceof Node) || el === target)
            return;
        const end = (ev) => {
            el.removeEventListener("touchend", end);
            el.removeEventListener("touchcancel", end);
            if (!el.isConnected)
                onTouch(ev);
        };
        el.addEventListener("touchend", end, { passive: true });
        el.addEventListener("touchcancel", end, { passive: true });
    };
    const onEnd = () => { if (program) {
        programEnds();
        return;
    } settle(); };
    // A HAND ON THE SCROLLBAR: a press on the element's own scrollbar (past its
    // client box) holds the scroll live until the pointer lifts. The engine's
    // `scrollend` cannot be trusted mid-drag — a program write to the offset
    // (a correction, a payback) ends ITS motion with one, and that is not the
    // user letting go.
    const onRelease = () => {
        held = false;
        removeEventListener("pointerup", onRelease, true);
        removeEventListener("pointercancel", onRelease, true);
        if (active)
            arm(QUIET);
    };
    const onPress = (e) => {
        if (!(target instanceof HTMLElement) || e.target !== target)
            return;
        const p = e;
        // The bar: past the client box (a classic scrollbar), or — an OVERLAY
        // scrollbar takes no room, so Safari reports its press inside the client
        // box — the band along the far edges where an overlay bar draws. Only a
        // press on the scroller element itself counts: a row is never the bar.
        const BAND = 20;
        if (p.offsetX < target.clientWidth - BAND && p.offsetY < target.clientHeight - BAND)
            return;
        programEnds();
        held = true;
        addEventListener("pointerup", onRelease, true);
        addEventListener("pointercancel", onRelease, true);
        live();
    };
    const opts = { passive: true };
    target.addEventListener("scroll", onScroll, opts);
    target.addEventListener("wheel", onWheel, opts);
    target.addEventListener("scrollend", onEnd, opts);
    for (const t of ["touchstart", "touchmove", "touchend", "touchcancel"])
        target.addEventListener(t, onTouch, opts);
    target.addEventListener("pointerdown", onPress, opts);
    addEventListener("keydown", onKey, { capture: true, passive: true });
    return {
        stop: () => {
            removeEventListener("keydown", onKey, true);
            target.removeEventListener("scroll", onScroll);
            target.removeEventListener("wheel", onWheel);
            target.removeEventListener("scrollend", onEnd);
            for (const t of ["touchstart", "touchmove", "touchend", "touchcancel"])
                target.removeEventListener(t, onTouch);
            target.removeEventListener("pointerdown", onPress);
            if (held)
                onRelease();
            if (timer !== undefined)
                clearPlatformTimeout(timer);
            programEnds();
            if (active) {
                active = false;
                report(false);
            }
        },
        touchDriven: () => active && byTouch,
        barHeld: () => held,
        program: () => {
            if (active || touches > 0)
                return; // the user holds it: their scroll, not ours
            program = true;
            if (programTimer !== undefined)
                clearPlatformTimeout(programTimer);
            programTimer = platformTimeout(programEnds, endsItself ? BACKSTOP : QUIET);
        },
    };
}
/** The page scroll's watch (boot.ts), so a request to the page marks its motion. */
let PAGE_WATCH = null;
export function setPageScrollWatch(w) { PAGE_WATCH = w; }
export function pageScrollWatch() { return PAGE_WATCH; }
//# sourceMappingURL=page-scroll.js.map