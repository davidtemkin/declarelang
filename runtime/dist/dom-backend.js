// dom-backend — the DOM host: what the page renderer (engine/dom-renderer.ts) writes every view
// through, and the features the browser keeps state for.
//
// Each view is one absolutely positioned element, nested as the views are, so a child's x and y are
// relative to its parent; the engine decides every size and place, and the browser does no layout
// of views. The renderer writes each view's basics — place, size, transform, visibility, paint,
// text, drawing, clip, effects, input — the same way for every view, with the element-level helpers
// here (pointerTarget, boxClip, placeChild, setClipPath, the effects).
//
// A view whose feature the browser keeps state for adopts a DomSurface over its element: a scroller
// (its pane, extents, scroll calls and pinned children), the root page, an image or media, an island,
// a rich-text flow. The surface holds that feature's state and nothing else; it follows the
// renderer's writes where its feature depends on them (the root's size).
//
// Input rides the browser's own hit-testing: a view takes the pointer when it has a sink, a cursor
// or is a selectable region (pointerTarget), content elements stay inert, and a press resolves to
// the nearest view with a sink; the pairing and click rules are shared with the canvas (input.ts).
import { localPoint, declareTransformed, throughTransforms, watchScrolling, pageScrollWatch, TRANSFORMS, TX } from "./page-scroll.js";
export { localPoint, watchScrolling, setPageScrollWatch } from "./page-scroll.js";
import { pageCanPan, programScrolls } from "./pointer-dispatch.js";
import { pinchFromWheel, pinchFromGesture } from "./trackpad-pinch.js";
import { sharedClock } from "./animate.js";
import { setGraphicsSource } from "./metric-sources.js";
import { notifyIslandSlot } from "./backend.js";
import { colorToCss, insetSides, isGradient } from "./value.js";
import { filterCss } from "./filter-css.js";
import { tintFilterRef } from "./dom-effects.js";
import { revealRichAnchor as revealAnchorIn, richBlocks, richInlineSlots, richMetrics, setRichClamp, setRichContent, setRichWidth } from "./dom-rich.js";
import { routeInput, fingerHeldByDrag, passesWheel } from "./input.js";
import { provideCovered } from "./outside.js";
import { lockFocusZoom } from "./viewport-lock.js";
import { installDomSemantics } from "./semantics-dom.js";
import { luminanceOf } from "./editable-dom.js";
import { platformTimeout } from "./platform-time.js";
/** A child is being moved (placeChild): a native blur it causes is not the
 *  person leaving the field. */
let MOVING_FOCUS = false;
/** Is a surface moving a child now (the DOM renderer's fields ask, as its own moves are)? */
export const movingFocus = () => MOVING_FOCUS;
/** Move `el` (by `move`) without losing a focused field inside it. */
/** A TAP'S LATE MOUSEDOWN. On a touch device the browser sends its
 *  compatibility mouse events after the touch has ended — after the tap's own
 *  work has run. When that work moved the focus (a sheet the tap opened put it
 *  in its first field), the late mousedown on what was tapped takes the focus
 *  back: the field is left, and judged, before anyone has touched it. So that
 *  mousedown is refused its default, and the focus stays where the program put
 *  it. A tap whose work moved no focus — a tap into a text field, which that
 *  same mousedown is what focuses — is left alone. The runtime routes presses
 *  from pointer events, so nothing else hears the difference. */
const TAP_GUARDED = new WeakSet();
function guardTapFocus(doc) {
    if (TAP_GUARDED.has(doc))
        return;
    TAP_GUARDED.add(doc);
    let tap = null;
    doc.addEventListener("pointerdown", (e) => {
        tap = e.pointerType === "touch" ? { at: e.target instanceof Node ? e.target : null, moved: false, up: false } : null;
    }, true);
    doc.addEventListener("focusin", (e) => {
        if (tap === null || !(e.target instanceof Node))
            return;
        const t = e.target;
        // the tapped element taking focus itself (or what holds it) is the tap's own
        if (tap.at !== null && (t === tap.at || t.contains(tap.at) || tap.at.contains(t)))
            return;
        tap.moved = true;
    }, true);
    doc.addEventListener("pointerup", (e) => { if (tap !== null && e.pointerType === "touch")
        tap.up = true; }, true);
    doc.addEventListener("mousedown", (e) => { if (tap !== null && tap.up && tap.moved)
        e.preventDefault(); }, true);
    doc.addEventListener("click", () => { if (tap !== null && tap.up)
        tap = null; }, true);
}
function keepingFocus(el, move) {
    const active = el.ownerDocument.activeElement;
    const held = active !== null && active !== el.ownerDocument.body && el.contains(active) ? active : null;
    MOVING_FOCUS = held !== null;
    try {
        move();
    }
    finally {
        MOVING_FOCUS = false;
    }
    if (held !== null && el.ownerDocument.activeElement !== held)
        held.focus({ preventScroll: true });
}
// ── THE SELECTION REALIZATION (ruled 2026-07-30, superseding the COARSE
// stance of 07-29). The language fact is `selectable` (a provided value the
// text leaves read);
// its realization is SUBTRACTIVE ONLY: `user-select: none` lands on exactly
// the text leaves (Text runs, rich-flow hosts) whose effective `selectable`
// is false, and NOTHING ever writes `user-select: text` on painted content —
// selectable text sits at platform defaults, indistinguishable from any web
// page. (AMENDED 2026-08-06, David's selection-edges ruling: the page
// baseline is now an inherited `none` on <html> and stamped leaves DO wear
// explicit `text` — the 2026-07-29 "text island in a none page" trap turned
// out to be the EventRegion staleness solved by refreshSelectableRegion, not
// the explicit value itself; measured on the sim, drags on explicit-text
// runs pan fine once the region is rebuilt at settled geometry. What the
// none-baseline buys is the other measured bug: gap long-presses no longer
// find a selectable body under painted UI.)
// Boxes are never written — so native editables and islands stay selectable
// by inheritance with no opt-back-in, and a `selectable` region inside a
// tappable card needs no `text` to escape anything. Selectable leaves are
// additionally STAMPED `data-declare-selectable`, the fact the input
// router's selection-anchor guard reads (input.ts) — realization-derived,
// never inferred from handlers. The one deliberate `text` that remains is
// setEditable's, on a NATIVE editable element: already a text-interaction
// surface to the platform, no island semantics (claim-surface.md).
// ── The iOS selectable-region refresh ────────────────────────────────────────
// WebKit paints its touch EventRegions (the selectability bit included) per
// composited layer AT PAINT TIME, and iOS's text-interaction recognizers
// arbitrate every touch-down against that snapshot. A leaf stamped selectable
// while the boot is still laying text out gets its region painted at
// PRE-SETTLE geometry — and a pan that starts on such a leaf is then REFUSED
// outright: WebKit receives the whole unprevented touch stream and simply
// never scrolls, and never selects either (measured 2026-08-06, iOS 18.2 sim,
// the homepage — full hunt log in gestures.md; a same-node reattach or any
// later repaint of the leaf cures it, which is how the mechanism was pinned).
// The cure the runtime adopts: a selectable leaf is stamped wearing inline
// `user-select: none`, cleared two frames later — by then its geometry has
// settled, and clearing the property forces WebKit to rebuild the region at
// the leaf's REAL place. Invisible (selection is merely unavailable for two
// frames after the leaf appears), coalesced page-wide per flush, and it keeps
// the subtractive invariant AT REST: a selectable leaf still wears no
// explicit user-select once the flush has run.
let selectableRegionPending = null;
function refreshSelectableRegion(el) {
    const s = el.style;
    s.userSelect = "none";
    s.webkitUserSelect = "none";
    if (typeof requestAnimationFrame !== "function") {
        s.userSelect = "";
        s.webkitUserSelect = "";
        return;
    }
    if (selectableRegionPending !== null) {
        selectableRegionPending.push(el);
        return;
    }
    selectableRegionPending = [el];
    requestAnimationFrame(() => requestAnimationFrame(() => {
        const els = selectableRegionPending;
        selectableRegionPending = null;
        if (els === null)
            return;
        for (const e of els) {
            // Only if still stamped — `selectable` may have toggled off meanwhile,
            // and an unselectable leaf's `none` must stand.
            if (e.dataset.declareSelectable !== undefined) {
                // EXPLICIT `text`, not "": since the selection-edges fix the page
                // baseline is an inherited `none` (attachRoot), so a cleared value
                // would fall back to unselectable.
                const es = e.style;
                es.userSelect = "text";
                es.webkitUserSelect = "text";
            }
        }
    }));
}
/** Element → its surface's input sink. Setting a sink is also what flips the
 *  element's pointer-events on, so membership here and native hit-testability
 *  are the same fact. Module-level (not per-backend) because DomBackend is
 *  stateless; a WeakMap adds no lifetime. */
const SINKS = new WeakMap();
/** The declared-handler facts the router arbitrates with, per sinked element
 *  (input.ts HitTarget) — a parallel map so SINKS keeps its "is this a hit
 *  target" meaning exactly. */
const WANTS = new WeakMap();
/** A bare element's input (core/dom-renderer.ts): its sink and wants asked for when the router
 *  first meets it, so a view nobody touches makes neither. Its SINKS entry, till then, is a mark. */
const LAZY = new WeakMap();
const UNASKED = () => { };
function resolveLazy(from, to) {
    for (let x = from; x !== null; x = x === to ? null : x.parentElement) {
        const f = LAZY.get(x);
        if (f === undefined)
            continue;
        LAZY.delete(x);
        const got = f(x);
        if (got === null)
            SINKS.delete(x);
        else {
            SINKS.set(x, got.sink);
            WANTS.set(x, got.wants);
        }
    }
}
/** While the page is pinch-zoomed, a scroller's containment must yield to the
 *  user's viewport panning — measured on iPad (2026-07-28): iOS implements
 *  zoomed panning as scroll chaining, so a full-height pane with
 *  `overscroll-behavior: contain` cuts the chain at its edge and the app's
 *  bottom band becomes unreachable at any zoom > 1 (visible only during the
 *  elastic overscroll stretch). One document-level class, toggled from the
 *  visualViewport scale, relaxes every scroller's containment and touch-action
 *  exactly while zoomed — and only then, so the contain semantics (a pane
 *  bounces on its own edges, never flashes the page behind) hold at scale 1.
 *  The rule targets only `[data-declare-scroll]` (delegation is definitional
 *  there); claim-carrying elements keep their claims. Singleton per document. */
const ZOOM_WATCHED = new WeakSet();
/** `hideScrollbars = true` (View.hideScrollbars): the standard `scrollbar-width: none`,
 *  and for a WebKit without it, the same rule as a `::-webkit-scrollbar`
 *  that matches only the marked scroller — so every other pane keeps the
 *  platform's own overlay bar (see "Scrollbars are the platform's own"
 *  below). One rule per document. */
const NO_BAR_RULED = new WeakSet();
function ruleNoScrollbar(doc) {
    if (NO_BAR_RULED.has(doc))
        return;
    NO_BAR_RULED.add(doc);
    const style = doc.createElement("style");
    style.textContent = "[data-declare-nobar]{scrollbar-width:none}[data-declare-nobar]::-webkit-scrollbar{display:none}";
    doc.head.appendChild(style);
}
/** While a modal covers the program, the page's own scroll bar is not drawn (outside.ts). It keeps its
 *  room, so nothing moves; the property is inherited, so the panes inside take theirs back. Not on a
 *  page the program is only a part of. */
const COVER_RULED = new WeakSet();
provideCovered((_v, on) => {
    if (typeof document === "undefined")
        return;
    const doc = document, html = doc.documentElement;
    if (!on) {
        delete html.dataset.declareCovered;
        return;
    }
    if (doc.querySelector("[data-declare-app]")?.closest("[data-declare-embed]") !== null)
        return;
    if (!COVER_RULED.has(doc)) {
        COVER_RULED.add(doc);
        const style = doc.createElement("style");
        style.textContent = "html[data-declare-covered]{scrollbar-color:transparent transparent}html[data-declare-covered]>body{scrollbar-color:auto}";
        doc.head.appendChild(style);
    }
    html.dataset.declareCovered = "";
});
/** Can this device touch? `touch-action` speaks only to touch (and a pen's pans), and a browser
 *  pays for every element that carries one even where nothing can touch: desktop Safari rebuilds
 *  its map of where input may land over the whole layer at each repaint (a page of 24,000 elements
 *  and 1,200 claims: 99 ms a frame, 31 without them). So a device that cannot touch is given none —
 *  every gesture claim, a pane's and the root's default included. Asked once, at the first write. */
let CAN_TOUCH;
export function touchCapable() {
    return CAN_TOUCH ??= typeof navigator === "undefined" || (navigator.maxTouchPoints ?? 0) > 0
        || (typeof matchMedia === "function" && matchMedia("(any-pointer: coarse)").matches);
}
/** Write `el`'s touch-action — on a device that can touch (touchCapable). */
function setTouchAction(el, v) { if (touchCapable())
    el.style.touchAction = v; }
/** A view's own gesture claim follows the screen. A browser pays for each element that carries a
 *  touch-action whenever anything near it repaints (WebKit rebuilds its map of where input lands
 *  over the layer: on an iPhone, a page of 1,200 claimed controls took 70 ms a frame, 33 without
 *  them), and a finger lands only on what is on screen. So a claim is carried by an element within
 *  a screen's height of the viewport, and dropped beyond that — written at once when it is made,
 *  and let go only once the browser reports it far away; one that leaves the page is written
 *  back, so whatever is uncertain carries its claim. (A claim inside a scrolled pane comes back as
 *  the pane brings it in: the browser sees no further than a pane's clip.) */
const CLAIM = new Map();
let NEAR;
function nearWatch() {
    if (NEAR !== undefined)
        return NEAR;
    NEAR = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
        for (const e of entries) {
            const el = e.target, v = CLAIM.get(el);
            if (v === undefined)
                continue;
            if (el.dataset.declareScroll !== undefined) {
                NEAR.unobserve(el);
                CLAIM.delete(el);
                continue;
            } // (a pane writes its own)
            if (!el.isConnected) {
                NEAR.unobserve(el);
                CLAIM.delete(el);
                el.style.touchAction = v;
                continue;
            }
            const want = e.isIntersecting ? v : "";
            if (el.style.touchAction !== want)
                el.style.touchAction = want;
        }
    }, { rootMargin: "100% 0px 100% 0px" });
    return NEAR;
}
/** Write `el`'s own gesture claim (claimedTouchAction): carried while it is near the screen. */
function setClaim(el, v) {
    if (!touchCapable())
        return;
    const had = CLAIM.get(el);
    if (v === "" || v === "auto") {
        if (had !== undefined) {
            CLAIM.delete(el);
            NEAR?.unobserve(el);
        }
        el.style.touchAction = v;
        return;
    }
    const watch = nearWatch();
    if (watch === null) {
        el.style.touchAction = v;
        return;
    }
    CLAIM.set(el, v);
    if (had === undefined) {
        el.style.touchAction = v;
        watch.observe(el);
    }
    else if (el.style.touchAction === had)
        el.style.touchAction = v; // (near: the new claim now; far: when it comes back)
}
/** A scroll pane's touch-action: both axes delegated (`manipulation`, the cross
 *  axis to the enclosing regime) — unless it is a drag owner or sits inside one,
 *  where it pans only on its own axes, so its cross-axis pan does not chain past
 *  the owner's claim (docs/system-design/drag.md R9). Pinch stays the user's
 *  unless the owner declares the pinch family. */
function paneTouchAction(el) {
    const owner = el.dataset.declareDrag !== undefined ? el : el.parentElement?.closest("[data-declare-drag]") ?? null;
    if (owner === null)
        return "manipulation";
    const pans = [el.style.overflowX === "auto" ? "pan-x" : "", el.style.overflowY === "auto" ? "pan-y" : ""].filter(Boolean);
    const pinch = WANTS.get(owner)?.wantsPinch === true ? "" : "pinch-zoom";
    return [...pans, pinch].filter(Boolean).join(" ") || "none";
}
function watchPinchZoom(doc) {
    if (ZOOM_WATCHED.has(doc) || typeof visualViewport === "undefined" || visualViewport === null)
        return;
    ZOOM_WATCHED.add(doc);
    const style = doc.createElement("style");
    // a drag owner's pane, or one inside an owner, keeps its claim while zoomed
    style.textContent = "html.declare-zoomed [data-declare-scroll]:not([data-declare-drag]):not([data-declare-drag] [data-declare-scroll]){overscroll-behavior:auto !important;touch-action:auto !important}";
    doc.head.appendChild(style);
    const vv = visualViewport;
    const apply = () => { doc.documentElement.classList.toggle("declare-zoomed", vv.scale > 1.02); };
    vv.addEventListener("resize", apply);
    apply();
}
/** Realize an `ignoreScroll` element against its nearest enclosing scroll
 *  regime, read off its DOM ancestry (setIgnoreScroll marks; this resolves):
 *  a pane ancestor (`data-declare-scroll`) → the element moves into the
 *  pane's sticky frame; the app root ancestor → `position: fixed` against
 *  the viewport (the page regime — a fixed box adds no document extent, the
 *  extent-exclusion half of the rule, by the platform's own definition). No
 *  context found (not yet parented, or the root not yet stamped) → nothing;
 *  callers re-run at insert and at attachRoot. Top-level apps only for the
 *  fixed arm: an embedded island's root is stamped too, but sits offset in a
 *  host page where viewport-fixed coordinates would be wrong — its children
 *  stay put (the pane arm still applies inside island panes). */
/** Where a frame-adopted element came from, so it can be sent back. Adoption
 *  into a pane's sticky frame is a DOM MOVE out of the element's own parent,
 *  and the pane arm below was a one-way door: it could adopt but had no path
 *  home. That stranded chrome whose regime later resolved differently —
 *  measured on the homepage (2026-07-31): at attach the app root has not yet
 *  been stamped `data-declare-app`, so `applyScrollStyle` takes its PANE
 *  branch and marks it `data-declare-scroll`; every `ignoreScroll` child was
 *  then adopted into a sticky frame. attachRoot re-runs both (the root branch
 *  strips the pane's styles, and the sweep re-resolves each child to the page
 *  regime) — but nothing moved the children back, leaving `position: fixed`
 *  elements painting inside a `position: sticky` stacking context clipped by
 *  the root's `overflow: clip`. It composites correctly most of the time; on
 *  an iPad in landscape the homepage's header intermittently lost its clip
 *  and vanished, or painted below a gap. Restoring the parent is the fix; the
 *  sibling is kept too, so paint order survives the round trip. */
const FRAME_HOME = new WeakMap();
/** Pinned elements whose tree was not yet in the document when they were
 *  marked. A detached tree's regime is not yet knowable — its root still
 *  wears a pane's realization until attachRoot stamps it — and resolving
 *  against it adopted a pinned child into a pane frame and later sent it home
 *  behind siblings declared after it (a pinned first child painting over the
 *  whole app). So nothing resolves until it is in the document: attachRoot
 *  sweeps the app, and placeChild resolves what waited once its tree arrives. */
const PIN_PENDING = new Set();
function realizeIgnoreScroll(el) {
    if (!el.isConnected) {
        PIN_PENDING.add(el);
        return;
    }
    PIN_PENDING.delete(el);
    if (el.dataset.declareIgnorescroll === undefined) {
        if (el.style.position === "fixed")
            el.style.position = "absolute";
        anchorEnds(el);
        sendHome(el);
        return;
    }
    for (let p = el.parentElement; p !== null; p = p.parentElement) {
        if (p.dataset !== undefined && p.dataset.declareScroll !== undefined) {
            if (el.parentElement?.dataset.declareScrollframe === undefined) {
                const frame = makeScrollFrame(p);
                if (el.parentElement === p) {
                    // a child of the pane: its frame takes its place among the pane's
                    // children, so it paints where it is declared
                    p.insertBefore(frame, el);
                }
                else {
                    // held one level down (a clip box): its frame goes on top of the pane,
                    // and it is sent back to where it came from when it is no longer pinned
                    if (el.parentElement !== null)
                        FRAME_HOME.set(el, { parent: el.parentElement, next: el.nextElementSibling });
                    p.appendChild(frame);
                }
                frame.appendChild(el);
            }
            restackFrames(p);
            return;
        }
        if (p.dataset !== undefined && p.dataset.declareApp !== undefined) {
            // the page regime — but only where the root's frame IS the viewport
            const embedded = p.parentElement?.closest("[data-declare-app], [data-declare-embed]") ?? null;
            if (embedded === null) {
                el.style.position = "fixed";
                FIXED_EVER.add(el);
                unpromoteAbove(el);
            }
            else if (pansRoot(p) !== null) {
                // an embedded root its box pans: the box is its window, and a view that ignores the scroll
                // stands still in it as a pane's does, in a frame that sticks to the box
                if (el.parentElement?.dataset.declareScrollframe === undefined) {
                    const frame = makeScrollFrame(p);
                    if (el.parentElement === p)
                        p.insertBefore(frame, el);
                    else {
                        if (el.parentElement !== null)
                            FRAME_HOME.set(el, { parent: el.parentElement, next: el.nextElementSibling });
                        p.appendChild(frame);
                    }
                    frame.appendChild(el);
                }
                restackFrames(p);
                return;
            }
            anchorEnds(el);
            sendHome(el); // this regime is not a pane's — never leave it in a frame
            return;
        }
    }
}
/** A view fixed against the window and placed at its end edge is anchored
 *  there by the browser (`bottom: 0` / `right: 0`), so it stays against the
 *  edge through Safari's bars moving and the overscroll bounce with no script
 *  in the loop; the written top/left would follow a frame late. Elsewhere the
 *  written position stands.
 *
 *  Only an element ever made fixed (realizeIgnoreScroll, the page regime) can
 *  hold an end anchor or a band-grown height, so every other element returns at
 *  once: this runs on each x, y and height write, and those are most views on
 *  every frame of a moving scene. */
const FIXED_EVER = new WeakSet();
/** The height each view was given (the renderer's setHeight): what anchorEnds grows by the band. */
const GIVEN_H = new WeakMap();
export function noteGivenHeight(el, v) { GIVEN_H.set(el, v); }
/** A view pinned at the window's end (setEndAnchor) is anchored there by the platform. */
export function setEndAnchor(el, axis, on) {
    const k = axis === "y" ? "declareEndY" : "declareEndX";
    if (on)
        el.dataset[k] = "";
    else
        delete el.dataset[k];
    anchorEnds(el);
}
export function anchorEnds(el) {
    if (!FIXED_EVER.has(el))
        return;
    const fixed = el.style.position === "fixed";
    const y = fixed && el.dataset.declareEndY !== undefined, x = fixed && el.dataset.declareEndX !== undefined;
    // THE HOME INDICATOR'S BAND, by the browser. A bar at the window's foot runs
    // its box down through the band (its fill reaches the screen's edge) while
    // what it holds stays above it: the height grows by the inset in CSS, so it
    // changes in the same frame as Safari's bars, which change the inset. Script
    // measuring the inset and writing a height popped a frame or more late. The
    // view model places the content above the band (alignRule) — 0 where the
    // page does not reach under the phone's chrome (no `edges = cover`).
    const given = GIVEN_H.get(el);
    const h = given !== undefined ? String(given) : undefined;
    if (y) {
        el.style.top = "auto";
        el.style.bottom = "0px";
        if (h !== undefined)
            el.style.height = `calc(${h}px + env(safe-area-inset-bottom, 0px))`;
    }
    else {
        if (el.style.bottom !== "")
            el.style.bottom = "";
        if (h !== undefined && el.style.height.startsWith("calc("))
            el.style.height = h + "px";
    }
    if (x) {
        el.style.left = "auto";
        el.style.right = "0px";
    }
    else if (el.style.right !== "")
        el.style.right = "";
}
/** Return a frame-adopted element to the parent it was taken from (no-op if it
 *  is not in a sticky frame). The remembered sibling is honoured only while it
 *  is still a child of that parent — it may itself have been adopted since. */
function sendHome(el) {
    const frame = el.parentElement;
    if (frame?.dataset.declareScrollframe === undefined)
        return;
    const pane = frame.parentElement;
    const home = FRAME_HOME.get(el);
    FRAME_HOME.delete(el);
    if (home !== undefined) {
        const next = home.next !== null && home.next.parentElement === home.parent ? home.next : null;
        home.parent.insertBefore(el, next);
    }
    else if (pane !== null) {
        pane.insertBefore(el, frame); // its frame stood in its place
    }
    // A frame that holds nobody is litter — and litter of exactly the kind this
    // bug hid in. makeScrollFrame builds one the moment it is needed.
    if (frame.childElementCount === 0)
        frame.remove();
    if (pane !== null)
        restackFrames(pane);
}
/** A pinned child's STICKY FRAME: a zero-size, in-flow `position: sticky`
 *  element holding the one child, standing in that child's place among the
 *  pane's children. The compositor holds it at the pane's frame origin while
 *  content scrolls beneath — so the child rides the frame with no per-frame JS
 *  and no lag. Zero-size + visible overflow: it occupies no layout space among
 *  the (absolute) content and contributes nothing to the scroll range itself,
 *  and since everything else in a pane is out of flow, it sits at the top
 *  wherever it stands in the order. One frame per child keeps paint order the
 *  declared order for a view that asks for it (`onTop: false`): chrome declared
 *  before the content paints under it, chrome declared after paints over it;
 *  a view on top paints over the content wherever it is declared (restackFrames). */
/** The box that pans an embedded app root, when one does: an island's box, which scrolls the
 *  program it holds as a window scrolls a page (engine/islands.ts). */
function pansRoot(root) {
    const box = root.parentElement;
    return box !== null && box.style.overflow === "auto" && root.dataset.declareApp !== undefined ? box : null;
}
/** A panning box as the window the root's page realization drives. */
function boxAsWindow(box) {
    return {
        get scrollY() { return box.scrollTop; },
        get scrollX() { return box.scrollLeft; },
        scrollTo(o) { box.scrollTo(o); },
    };
}
function makeScrollFrame(scrollerEl) {
    const frame = scrollerEl.ownerDocument.createElement("div");
    frame.dataset.declareScrollframe = "1";
    const s = frame.style;
    s.position = "sticky";
    seatScrollFrame(frame, scrollerEl);
    s.width = "0";
    s.height = "0";
    s.overflow = "visible";
    return frame;
}
/** The lift of a view that stands on top of its siblings (setOnTop): over a paint guest (travelWith's
 *  1) and over a frame that is only declared last (2). */
const ON_TOP_Z = "3";
/** The lift of a pane's frames. A frame with content after it is placed by
 *  the order alone, as any child is. A frame after all the content is lifted
 *  above a paint guest's lift (travelWith's 1) as well: a ring riding the
 *  pane is part of the content, and paints under the chrome declared after
 *  it, as on canvas and the Mac. Run when a frame is made or let go, and when
 *  a child arrives in the pane. */
function restackFrames(scrollerEl) {
    let contentAfter = false;
    for (let k = scrollerEl.lastElementChild; k !== null; k = k.previousElementSibling) {
        if (!(k instanceof HTMLElement))
            continue;
        if (k.dataset.declareScrollframe !== undefined) {
            // (a frame whose view stands on top of its siblings, as a view that ignores the scroll does
            // unless it says `onTop: false`, is lifted whatever follows it: the frame is a stacking
            // context, so the view's own lift counts only inside it. The frame takes the view's, so that
            // it and a scrolling view raised over it stand in the order they come in)
            const onTop = k.firstElementChild?.style.zIndex === ON_TOP_Z;
            const z = onTop ? ON_TOP_Z : contentAfter ? "" : "2";
            if (k.style.zIndex !== z)
                k.style.zIndex = z;
            // a view's element (a surface's, or a bare one the kernel-first renderer keeps by handle), not a
            // guest or the strut
        }
        else if ((DOM_SURFACE.has(k) || k.$dk !== undefined) && k.style.zIndex === "")
            contentAfter = true;
    }
}
/** The frame's origin is the pane's own, not its content box's. A padded
 *  pane carries its inset as CSS padding (setPadding), which would place the
 *  in-flow frame inside the inset and hold it there when stuck, so a pinned
 *  child, already shifted by the inset in view.ts, would get it twice. The
 *  start sides cancel it, flowing and stuck. Re-run whenever the padding changes. */
function seatScrollFrame(frame, scrollerEl) {
    const t = scrollerEl.style.paddingTop, l = scrollerEl.style.paddingLeft;
    const top = t === "" || t === "0px" ? "0" : `-${t}`, left = l === "" || l === "0px" ? "0" : `-${l}`;
    const s = frame.style;
    s.top = top;
    s.marginTop = top;
    s.left = left;
    s.marginLeft = left;
}
/** Surfaces that carry BOTH a path clip and a sink. The browser must never
 *  see such an element as a pointer target: a clip-path'd hittable overlay
 *  blocks native wheel scrolling and selection UNDERNEATH it — across the
 *  whole element box, even where the clip cuts the overlay away (the engines'
 *  scroll targeting consults a coarser notion of hittability than their
 *  hit-testing). So a carved sink is realized CSS-inert (pointer-events:none)
 *  and the router resolves its hits HERE, by the same isPointInPath
 *  subtraction the canvas walk makes — the clip's promise ("the clipped-away
 *  part of an interactive box falls through") kept by the runtime instead of
 *  leaked to the app. Iterated per event, so a plain Map (destroy() removes). */
const CARVED = new Set();
/** Each view's path clip (its path data, and the Path2D made from it when first hit-tested). */
const CLIP_PATH = new Map();
/** Views a person may select text across: a press on the gaps between their blocks starts a
 *  selection, as on a page (selection phase 2, ruled 2026-08-06). */
const REGION = new WeakSet();
/** WHETHER A VIEW TAKES THE POINTER, for every view. It does when it has a sink (a handler, a link,
 *  a scroll axis), a cursor, or is a selectable region — the `in` class, whose pointer-events the
 *  sheet makes `var(--pe, auto)`, so an ancestor's `pointerEvents = "none"` (the variable) switches
 *  a whole subtree off and an `"auto"` below switches part of it back on. A sink with a path clip
 *  is CARVED instead: CSS-inert, its hits answered by the router (CARVED, above). */
export function pointerTarget(el) {
    const carved = CLIP_PATH.has(el) && SINKS.has(el);
    if (carved)
        CARVED.add(el);
    else
        CARVED.delete(el);
    const want = !carved && (SINKS.has(el) || el.style.cursor !== "" || REGION.has(el) || el.dataset.declareScroll !== undefined);
    if (want !== el.classList.contains("in"))
        el.classList.toggle("in", want);
}
/** A view's path clip (null: none). clip-path clips native hit-testing along with the pixels, so the
 *  clipped-away part of an interactive box falls through — the same subtraction the canvas walk's
 *  isPointInPath makes (for a clipped sink, with the router's help: CARVED). */
export function setClipPath(el, d) {
    el.style.clipPath = d === null ? "" : `path("${d}")`;
    if (d === null)
        CLIP_PATH.delete(el);
    else
        CLIP_PATH.set(el, { d, obj: null });
    pointerTarget(el);
}
/** Is a view-local point inside the view's clip: its path where it has one, else its box. */
export function insideClipOf(el, lx, ly) {
    const c = CLIP_PATH.get(el);
    if (c === undefined)
        return lx >= 0 && ly >= 0 && lx < el.offsetWidth && ly < el.offsetHeight;
    c.obj ??= new Path2D(c.d);
    return carveHitCtx().isPointInPath(c.obj, lx, ly);
}
/** Does a viewport point fall in a carved sink's clipped region? Local coordinates unwind a uniform
 *  scale (rect against layout box), then the Path2D answers with the canvas walk's nonzero rule. A
 *  sink switched off (`pointerEvents = "none"` here or above) is no target. */
function carvedHit(el, cx, cy) {
    const c = CLIP_PATH.get(el);
    if (c === undefined || !el.isConnected)
        return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || cx < r.left || cx >= r.right || cy < r.top || cy >= r.bottom)
        return false;
    if (getComputedStyle(el).getPropertyValue("--pe").trim() === "none")
        return false;
    c.obj ??= new Path2D(c.d);
    if (declareTransformed(el)) {
        // a declare transform (own or ancestral) on the chain: full inversion
        const p = throughTransforms(el, cx, cy);
        return carveHitCtx().isPointInPath(c.obj, p.x, p.y);
    }
    // no declare transform, but possibly a foreign uniform scale from an embedding host page
    const k = el.offsetWidth > 0 ? r.width / el.offsetWidth : 1;
    return carveHitCtx().isPointInPath(c.obj, (cx - r.left) / k, (cy - r.top) / k);
}
/** What a view says of the text in it. Selectable (see REGION): pointer-hittable and explicitly
 *  `text`, stamped. Not: `none`, the sheet's `ns`. Undefined: it says nothing, and inherits. A run of
 *  text inherits both parts, `user-select` and whether the pointer finds it (`--sel`), so it neither
 *  asks nor is told. */
export function setSelectableRegion(el, on) {
    const st = el.style;
    el.classList.toggle("ns", on === false);
    if (on !== true && !REGION.has(el))
        return;
    if (on === true) {
        st.setProperty("--sel", "auto");
        REGION.add(el);
        st.userSelect = "text";
        st.webkitUserSelect = "text";
        el.dataset.declareSelectable = "1";
        refreshSelectableRegion(el);
    }
    else {
        REGION.delete(el);
        st.removeProperty("--sel");
        st.userSelect = "";
        st.webkitUserSelect = "";
        delete el.dataset.declareSelectable;
    }
    pointerTarget(el);
}
/** THE BOX CLIP is containment, not just paint (backend.ts): `overflow: clip` clips pixels AND
 *  hit-testing to the box (rounded — it follows border-radius), makes the element a non-scroll
 *  container that no focus, script or scrollIntoView can shift, and removes the children's share of
 *  every ancestor's scrollable overflow — so a child parked beyond a clipped box (the calendar's
 *  detail panel; a clipped App frame) can never grow the document a scroll extent. `clip`, not
 *  `hidden`: a hidden box is still a scroll container. Where a child is exempt (`ignoreClip`), the
 *  clip is the inner box's that holds the others; a scroller already clips to its box, and its
 *  overflow is its scroll, so its clip is kept as a fact and written when the scroll comes off. */
const BOX_CLIPPED = new WeakSet();
export function boxClip(el, on) {
    if (on)
        BOX_CLIPPED.add(el);
    else
        BOX_CLIPPED.delete(el);
    if (on && !PARTITIONED.has(el) && el.querySelector(":scope > [data-declare-ignoreclip]") !== null)
        partition(el);
    if (PARTITIONED.has(el)) {
        for (const b of Array.from(el.children))
            if (isBox(b))
                b.style.overflow = on ? "clip" : "";
    }
    else if (el.dataset.declareScroll === undefined)
        el.style.overflow = on ? "clip" : "";
}
export const boxClipped = (el) => BOX_CLIPPED.has(el);
/** Each view's element → its surface, so a change of `pointerEvents` can reach
 *  the surfaces below it (a `"none"` switches off its whole subtree). */
const DOM_SURFACE = new WeakMap();
let lookStats = null;
export function provideLookStats(f) { lookStats = f; }
const domGraphics = () => {
    const r = lookStats?.() ?? null;
    return { renderer: "dom", drawings: { count: r?.drawings ?? 0, bytes: r?.canvasBytes ?? 0 }, layers: PROMOTED.size, rasterCache: r?.cache ?? null };
};
// The scroll offset each marked scroller was last TOLD to hold — the model's
// answer, kept because the element's own is not always available to give
// (see setVisible: a `display: none` scroller reads 0, refuses writes, and
// restores its private offset on show). Written on every push, including the
// ones the mirror-echo guard skips, so it is never staler than the model.
const SCROLL_WANT = new WeakMap();
let SCROLL_WANT_ANY = false;
function want(el) {
    let w = SCROLL_WANT.get(el);
    if (w === undefined) {
        w = {};
        SCROLL_WANT.set(el, w);
        SCROLL_WANT_ANY = true;
    }
    return w;
}
/** A held offset, resolved against the range the element has NOW. `Infinity`
 *  is the honest "far end" request (View.scrollTo) — it must resolve at
 *  application time, because CSSOM normalizes a non-finite scrollTop to 0
 *  (the top!), and a hidden element's range reads 0 anyway. Overshooting is
 *  fine: the browser clamps a finite number itself. */
function wantY(el, v) { return v === Infinity ? el.scrollHeight : v; }
/** The runtime writes a pane's offset: noted as its own, so the scroll event it causes is not taken
 *  for a finger's (pointer-dispatch.ts). */
function setTop(el, v) { programScrolls(el, v, el.scrollLeft); el.scrollTop = v; }
function setLeft(el, v) { programScrolls(el, el.scrollTop, v); el.scrollLeft = v; }
function wantX(el, v) { return v === Infinity ? el.scrollWidth : v; }
/** Put the model's offsets back on a subtree that has just become showable —
 *  the element itself and every marked scroller inside it (an ancestor's
 *  reveal is the moment a descendant pane can take a write at last). */
function reassertScroll(root) {
    const put = (el) => {
        const w = SCROLL_WANT.get(el);
        if (w === undefined)
            return;
        if (w.y !== undefined) {
            const t = wantY(el, w.y);
            if (Math.abs(el.scrollTop - t) > 0.5)
                setTop(el, t);
        }
        if (w.x !== undefined) {
            const t = wantX(el, w.x);
            if (Math.abs(el.scrollLeft - t) > 0.5)
                setLeft(el, t);
        }
    };
    put(root);
    root.querySelectorAll("[data-declare-scroll]").forEach(put);
}
/** Shared 2D context for Path2D point tests (the canvas backend's hitCtx twin). */
let carveCtx = null;
function carveHitCtx() {
    return (carveCtx ??= document.createElement("canvas").getContext("2d"));
}
const FIT_POS = { start: "0%", center: "50%", end: "100%" };
/** Is `a` painted above `b`? Our surfaces are untransformed absolutes in one
 *  stacking context, so paint order IS document order — and a descendant
 *  paints above its ancestor, which PRECEDING also answers (an ancestor's
 *  opening tag precedes its descendants). Mirrors the canvas walk's
 *  reverse-child-order probing. */
function paintedAbove(a, b) {
    return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
}
export class DomBackend {
    defersHidden = true;
    /** the renderer it is: the kernel-first core shows a program through its own DOM renderer where
     *  this backend is handed it (core/mount.ts) */
    renderer = "dom";
    /** Fragment-href realization base (location.md §0.9). null (the default,
     *  top level) = this document's own page. "" = an EMBEDDED app: fragment
     *  refs realize no native anchor at all (they would target the HOST page's
     *  fragment; routing still follows in-app). A URL = an embedder that knows
     *  the child's true program address, restoring the native affordances. */
    linkBase = null;
    // What each view is to assistive technology, on its own element, and real
    // focus (accessibility.md §5.2) — installed before the first surface, since a
    // mount attaches the whole tree before it attaches the root; unless the
    // program leaves the layer out.
    constructor() {
        setGraphicsSource(domGraphics);
        if ((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) && typeof document !== "undefined")
            installDomSemantics(document);
    }
    createSurface() {
        const s = new DomSurface();
        s.linkBase = this.linkBase;
        return s;
    }
    /** A surface over a view's own element (the DOM renderer's: engine/dom-renderer.ts). */
    adoptSurface(el) {
        const s = new DomSurface(el);
        s.linkBase = this.linkBase;
        return s;
    }
    attachRoot(host, root) {
        // Is this app EMBEDDED inside another Declare app (rendered into an island box
        // that lives in an outer app's marked tree)? An embedded app owns only its
        // box: it must NOT repaint the page's <body> background, and the outer app's
        // input router must ignore events inside it (see the boundary check below).
        // Inside another app's tree, or a foreign page's marked host div
        // (data-declare-embed, boot.ts isEmbedded) — either way, not the page's app.
        const embedded = typeof host.closest === "function" && host.closest("[data-declare-app], [data-declare-embed]") !== null;
        // Every surface is absolutely positioned (see DomSurface), so the tree
        // needs a positioned ancestor to anchor to; otherwise the root would
        // position against the viewport instead of `host` on a plain (static)
        // host element. Only touch it if the caller hasn't already opted into
        // a positioning scheme of their own.
        if (getComputedStyle(host).position === "static")
            host.style.position = "relative";
        const rootEl = root.element;
        // Mark the app root: the ONE DOM signal a child reads to know it is embedded
        // (index.ts isEmbedded), and the boundary the input router stops at so an
        // outer app never double-handles a click that belongs to an embedded child.
        rootEl.dataset.declareApp = "";
        root.becomeRoot();
        // Selection is realized at the LEAVES (see the ruling above the class):
        // the root writes no `user-select` at all. What the root does own is the
        // tap flash — WebKit's gray tap-highlight rectangle is feedback for a
        // page that gives none, and a painted UI draws its own (`pressed`); the
        // property inherits, so one write covers every view.
        rootEl.style.webkitTapHighlightColor = "transparent";
        // The selection-edges fix (RULED 2026-08-06, David — "do the normal web
        // page thing" INSIDE selectable regions, painted-UI outside): the page
        // baseline is user-select NONE, carried on <html> so body inherits it
        // (input.ts suppressSelection toggles body's own style; its "" restore
        // then falls back to this inherited none, never to a selectable body).
        // Stamped selectable leaves override with EXPLICIT `text` — the measured
        // iOS bug this kills: a long-press on the GAPS between views hit the
        // selectable body and popped a text selection over painted UI
        // (gestures.md, 2026-08-06). Top-level only: an island must not restyle
        // its host page's root.
        if (!embedded) {
            const hs = rootEl.ownerDocument.documentElement.style;
            hs.userSelect = "none";
            hs.webkitUserSelect = "none";
        }
        else
            rootEl.classList.add("ns"); // (nor does it take what its host says of the host's text)
        // Touch gestures are NOT suppressed here: the browser owns every gesture
        // until a view claims one by declaring the handler that answers it
        // (refreshTouchAction — the app root's default keeps pan for an app the
        // browser scrolls and keeps pinch-zoom for everyone; double-tap zoom is
        // the one gesture a painted UI always takes, since two quick taps on a
        // control must not lurch the page). Runs after the declareApp mark above
        // so the root default applies — and after the embedded fact is stamped,
        // since an island's default is `manipulation` (the finger belongs to the
        // host page's regime), and the root element is not yet in the host here.
        root.embeddedRoot = embedded;
        root.applyLanguage();
        root.refreshTouchAction();
        // …but touch-action alone does not retire double-tap zoom on iOS.
        // Measured (2026-08-06, iOS 18.2 sim, tools/internal/sim): with
        // `manipulation` on the ROOT — and even ON the tapped element — a double
        // tap still smart-zoomed to 1.6. What WebKit's heuristic actually
        // consults is whether the tap lands on (or under) an element with a
        // CLICK LISTENER — and Declare wires all input at the window, so every
        // element reads as dead content. One no-op listener on the root makes
        // the whole painted UI "interactive" to the heuristic and retires smart
        // zoom app-wide (measured: doubleClick delivered at scale 1; a click-only
        // view's double tap became two clicks, no zoom) — which is exactly the
        // root default's stated intent. Pinch-zoom is untouched: the heuristic
        // gates only the double-tap gesture. Inert otherwise: the router never
        // reads element listeners.
        rootEl.addEventListener("click", () => { });
        // …and while the user IS pinch-zoomed, scroller containment yields to
        // viewport panning (see watchPinchZoom — the measured iOS chain trap).
        watchPinchZoom(host.ownerDocument);
        guardTapFocus(host.ownerDocument);
        // The ROOT's scroll regime is the page (applyScrollStyle's root branch) —
        // but attach ran before the declareApp stamp, so the element still wears
        // the PANE realization. Re-apply now that root-ness is knowable.
        root.applyScrollStyle();
        // NOTE the frame does NOT clip here: an app larger than its host scrolls
        // natively — "exterior" scrolling, the browser over the app object — and
        // that stays expressible. An app designed as a fixed window (everything
        // in-frame, no browser scrolling — the calendar) declares `clip = true`
        // on its App, whose box-clip is true CONTAINMENT (boxClip).
        host.appendChild(rootEl);
        // Resolve ignoreScroll children AFTER the append, never before: the
        // fixed-vs-stay-put arm reads the ROOT's OWN ancestry to ask "is this app
        // embedded?", and a detached root has no ancestry — every island child
        // then read as top-level and its chrome landed `position: fixed` against
        // the HOST page's viewport (measured: a hosted app's header painting over
        // the desktop's menu bar at the screen origin, its own window nowhere in
        // sight). With the root parented first, a top-level app still resolves to
        // the page regime and an island's chrome stays put in its box.
        rootEl.querySelectorAll("[data-declare-ignorescroll]").forEach((el) => realizeIgnoreScroll(el));
        // Paint the page BEHIND the app with the app's own background — so Safari's
        // rubber-band overscroll and any sub-pixel edge match the app instead of
        // flashing white. Automatic for any TOP-LEVEL app: we read the root's realized
        // background (fill was applied at attach(), before attachRoot). `html`
        // height:100% + margin:0 keep the fill covering the whole frame. An embedded
        // app fills only its box, so it must not touch the shared page <body>.
        const doc = host.ownerDocument;
        const bg = getComputedStyle(rootEl).backgroundColor;
        if (!embedded && bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
            doc.documentElement.style.background = bg;
            doc.body.style.background = bg;
            doc.documentElement.style.height = "100%";
            doc.body.style.height = "100%";
            doc.body.style.margin = "0";
            // theme-color: the browser-chrome color channel (see setFill, which
            // keeps it live when the app's fill is a constraint).
            let tc = doc.querySelector('meta[name="theme-color"]');
            if (tc === null) {
                tc = doc.createElement("meta");
                tc.name = "theme-color";
                doc.head.appendChild(tc);
            }
            tc.content = bg;
        }
        // A horizontal trackpad swipe over an app must never become the browser's
        // back/forward history gesture — that navigates the whole page away, out from
        // under the running app. A `scrollsX` pane swallows the delta where it can, but
        // a swipe over non-scrolling content (or a scroller already at its edge) still
        // reaches the page, so opt the root scroller OUT of the gesture at the source.
        // Vertically the page bounces only when it is the App's scroller
        // (pageBounce). Top-level only — an embedded island must not reach up and
        // change the host page's behavior.
        if (!embedded) {
            doc.documentElement.style.overscrollBehaviorX = "none";
            doc.body.style.overscrollBehaviorX = "none";
            root.pageBounce();
        }
        // Input: the browser's own hit-test picks the target (only sinked
        // surface elements accept pointer events — everything else is
        // pointer-inert, see DomSurface), so resolution is just "walk up to the
        // nearest surface with a sink and localize the point to its box". The
        // pairing/click rule is the shared router's (input.ts).
        root.stopInput = routeInput(() => rootEl.isConnected, (e) => {
            let el = e.target instanceof HTMLElement && rootEl.contains(e.target) ? e.target : null;
            // A view hit only for its cursor takes no press: the press goes to the
            // topmost view beneath it that does — a sibling as readily as an
            // ancestor, as the canvas and native walks pass it over.
            if (el !== null && !SINKS.has(el) && el.style.cursor !== "") {
                el = null;
                for (const c of rootEl.ownerDocument.elementsFromPoint(e.clientX, e.clientY)) {
                    if (c instanceof HTMLElement && rootEl.contains(c) && SINKS.has(c)) {
                        el = c;
                        break;
                    }
                }
            }
            // Ownership BEFORE the sink walk: the target's nearest enclosing app root
            // must be this rootEl, or the event belongs to an embedded child app and
            // its own router. This cannot be a check inside the walk — a sinked
            // element is exactly a pointer-events:auto element, so the browser's
            // hit-test lands directly ON it and the walk breaks there, never reaching
            // the child's root boundary; the outer router would then fire the
            // (globally-shared) sink a second time — every non-idempotent click
            // handler in an island ran twice (an island Checkbox toggled on+off per
            // click, a counter counted by 2).
            //
            // But the press is not INVISIBLE to the embedding app: it REMAPS to the
            // innermost OWNED element containing the child's root — the island — and
            // the sink walk continues from there. The child keeps the event for its
            // own views; the host hears a press ON ITS ISLAND (a different view, so
            // no double delivery), which is how a desktop window hosting an embedded
            // app comes to the front when its content is clicked.
            while (el !== null) {
                const owner = el.closest("[data-declare-app]");
                if (owner === rootEl || owner === null)
                    break;
                el = owner.parentElement;
            }
            while (el !== null) {
                if (SINKS.has(el))
                    break;
                el = el === rootEl ? null : el.parentElement;
            }
            // Carved sinks are invisible to the browser's hit-test (CSS-inert, see
            // CARVED) — probe them here and let the topmost carved region beat a
            // native candidate it paints above. The same walk order as canvas.
            for (const cel of CARVED) {
                if (cel === el || !rootEl.contains(cel))
                    continue;
                const owner = cel.closest("[data-declare-app]");
                if (owner !== rootEl && owner !== null)
                    continue; // an embedded app's — its own router resolves it
                if (!carvedHit(cel, e.clientX, e.clientY))
                    continue;
                if (el === null || paintedAbove(cel, el))
                    el = cel;
            }
            if (el === null)
                return null;
            // a bare element's sink, asked for now (core/dom-renderer.ts), and its ancestors', whose
            // wants the walk below reads; one that turns out to have none passes the press up
            resolveLazy(el, rootEl);
            while (el !== null && !SINKS.has(el))
                el = el === rootEl ? null : el.parentElement;
            if (el === null)
                return null;
            let pinch, hold, context, move;
            let drag;
            // the scroll axes (with range) from the pressed view up to its drag owner
            const kept = { x: false, y: false };
            // where a finger could pan from here (input.ts HitTarget.pans): a scroller
            // up the chain along an axis no drag owner below it claims, or the page
            const pans = { x: false, y: false };
            let openX = true, openY = true;
            for (let pe = el; pe !== null; pe = pe === rootEl ? null : pe.parentElement) {
                if (pe.hasAttribute("data-declare-scroll")) {
                    if (openY && pe.scrollHeight > pe.clientHeight + 1 && getComputedStyle(pe).overflowY !== "hidden")
                        pans.y = true;
                    if (openX && pe.scrollWidth > pe.clientWidth + 1 && getComputedStyle(pe).overflowX !== "hidden")
                        pans.x = true;
                }
                const pw = WANTS.get(pe);
                if (pw?.wantsDrag === true && SINKS.has(pe)) {
                    const ax = pw.claimAxis ?? "both";
                    if (ax !== "y")
                        openX = false;
                    if (ax !== "x")
                        openY = false;
                }
                if (drag === undefined && pe.hasAttribute("data-declare-scroll")) {
                    if (pe.scrollHeight > pe.clientHeight + 1 && getComputedStyle(pe).overflowY !== "hidden")
                        kept.y = true;
                    if (pe.scrollWidth > pe.clientWidth + 1 && getComputedStyle(pe).overflowX !== "hidden")
                        kept.x = true;
                }
                const w = WANTS.get(pe), ps = SINKS.get(pe);
                if (w === undefined || ps === undefined)
                    continue;
                if (pinch === undefined && w.wantsPinch === true)
                    pinch = { key: pe, sink: ps };
                if (hold === undefined && w.wantsHold === true)
                    hold = { key: pe, sink: ps };
                if (context === undefined && w.wantsContext === true)
                    context = { key: pe, sink: ps };
                if (move === undefined && w.wantsMove === true)
                    move = { key: pe, sink: ps };
                if (drag === undefined && w.wantsDrag === true)
                    drag = { key: pe, sink: ps, axis: w.claimAxis ?? "both", fromHold: w.wantsHold === true };
            }
            if (openY && pageCanPan("y") === true)
                pans.y = true;
            if (openX && pageCanPan("x") === true)
                pans.x = true;
            const p = localPoint(el, e.clientX, e.clientY);
            return { key: el, sink: SINKS.get(el), ...WANTS.get(el), pinch, hold, context, drag, move, kept, pans, x: p.x, y: p.y };
        }, (e) => localPoint(rootEl, e.clientX, e.clientY), undefined, !embedded);
        // Tap-to-dismiss for native editable fields. Desktop blurs a focused
        // input/textarea when you press a non-focusable element, but mobile Safari
        // keeps focus (and the keyboard) up when a plain view is tapped — so blur it
        // explicitly. A pointerdown that lands OUTSIDE the focused field blurs it;
        // capture phase runs before the field could re-assert focus, and a tap ON a
        // field (this one or another) is left to native focus handling. The listener
        // is scoped to this app's rootEl (an embedded app won't dismiss for taps in
        // its neighbours) and dies with the element — no teardown needed.
        rootEl.addEventListener("pointerdown", (e) => {
            const active = doc.activeElement;
            if (!(active instanceof HTMLElement))
                return;
            if (active.tagName !== "INPUT" && active.tagName !== "TEXTAREA")
                return;
            if (!rootEl.contains(active))
                return;
            const t = e.target;
            if (t instanceof Element && t.closest("input,textarea") !== null)
                return;
            active.blur();
        }, true);
        // The full-gesture-control clause (Rule 3): an app that claimed every
        // finger (its App declares the raw touch family) runs its own gesture
        // arithmetic, and an iOS focus auto-zoom arriving mid-gesture would shear
        // every coordinate that engine integrates. While such an app holds focus
        // in a field, suspend the auto-zoom; let go on blur (viewport-lock.ts —
        // the user's own pinch survives the lock, measured 2026-07-27). Every
        // other app keeps the browser's behavior untouched; the compiler flags a
        // sub-16px field instead. Top-level only — an embedded island must not
        // rewrite the host page's viewport.
        if (!embedded && WANTS.get(rootEl)?.wantsTouch === true) {
            lockFocusZoom(rootEl, () => rootEl.isConnected);
        }
    }
}
// Scrollbars are the platform's own. An earlier build injected a persistent,
// space-reserving `::-webkit-scrollbar` (+ `scrollbar-gutter: stable`) so a bar was
// always visible — but styling `::-webkit-scrollbar` opts Safari OUT of its native
// overlay bar and into a wide, always-on legacy one — a downgrade from what the
// platform gives for free. We now inject nothing: `overflow: auto` gives each pane
// the OS default — an overlay bar where the platform draws one, or the classic
// bar the OS/user setting dictates elsewhere.
// ── island slot notifications (the host's registration seam) ─────────────────
//
// The host used to DISCOVER islands by scanning `[data-declare-slot]` every
// frame (host-client's mtick), and a second polling loop here mirrored a
// mounted child's `appName` up to the island's `childName`. Both questions are
// answered by events the runtime itself performs: `setEmbed` runs at slot mark
// AND re-mark (the slot string carries the env segment, so an env change
// re-marks), so a registered sink hears about every island the moment it
// exists — no scan, no standing frame. The childName mirror moved to the host
// (an `observe` on the mounted child's `appName`, host-client renderChild),
// where the child's lifetime is actually known; the mac backend keeps its own
// copy of the mirror for its native windows. Registration replays existing
// slots, so a host that wires up after first render misses nothing.
// (island sinks live in backend.ts now — one registry for EVERY backend; the
// canvas islands have no element, so the DOM-only querySelectorAll replay and
// the element-typed sink signature both retired with the move)
/** island element → its view — backend-internal bookkeeping for the CLEAR
 *  notification (the discovery events carry the view; the __declareView
 *  expando retired with the scrub). */
const ISLVIEW = new WeakMap();
/** Materialize the inner clip container for a box-clipped element: adopt the
 *  ordinary children (in order), inherit the rounding, move the overflow. Used
 *  from BOTH sides of the arrival race — the parent's boxClip/placeChild
 *  and a child's late-flushed setIgnoreClip. Idempotent. */
/** A CLIPPED VIEW WITH A CHILD EXEMPT FROM ITS CLIP (`ignoreClip`) is PARTITIONED: its ordinary
 *  children live in clip boxes — each an inset-0 box that clips as the view would, rounded as it is —
 *  and the exempt ones on the outer element between them, so the children keep their declared order:
 *  a run of ordinary children before an exempt one is one box, the run after it another. The outer
 *  element keeps all the decoration (the radius rounds the boxes' paint by `inherit`; the shadow is
 *  the outer's). A program that never writes `ignoreClip` has none. */
const PARTITIONED = new WeakSet();
const isBox = (x) => x.dataset?.declareClipbox === "1";
const exemptEl = (x) => x.dataset?.declareIgnoreclip === "1";
/** A partitioned view's children in order: each box's in turn, the exempt ones where they stand. */
function flatKids(parent) {
    const out = [];
    for (const c of Array.from(parent.children)) {
        if (isBox(c))
            out.push(...Array.from(c.children));
        else
            out.push(c);
    }
    return out;
}
/** Lay a partitioned view's children out as `flat` says: runs of ordinary children in boxes (the ones
 *  it has reused in order, more made as needed, the empty ones let go), exempt ones between them.
 *  Only what is out of place moves. */
function layoutPartition(parent, flat) {
    const items = [];
    for (const x of flat) {
        if (exemptEl(x))
            items.push(x);
        else {
            const last = items[items.length - 1];
            if (Array.isArray(last))
                last.push(x);
            else
                items.push([x]);
        }
    }
    const boxes = Array.from(parent.children).filter(isBox);
    const clip = BOX_CLIPPED.has(parent) ? "clip" : "";
    let bi = 0;
    const top = items.map((it) => {
        if (!Array.isArray(it))
            return it;
        let box = boxes[bi++];
        if (box === undefined) {
            box = parent.ownerDocument.createElement("div");
            box.style.position = "absolute";
            box.style.inset = "0";
            box.style.borderRadius = "inherit";
            // (it clips; it is no view, and takes no press — the views in it take their own)
            box.style.pointerEvents = "none";
            box.dataset.declareClipbox = "1";
        }
        box.style.overflow = clip;
        return box;
    });
    const put = (container, wanted) => {
        let at = container.firstElementChild;
        for (const w of wanted) {
            if (at === w) {
                at = at.nextElementSibling;
                continue;
            }
            if (w.isConnected)
                keepingFocus(w, () => container.insertBefore(w, at));
            else
                container.insertBefore(w, at);
        }
    };
    // (what the outer holds that is no view's, and no box — a drawing, a text run — stays first)
    const others = Array.from(parent.children).filter((c) => !isBox(c) && !flat.includes(c));
    put(parent, [...others, ...top]);
    items.forEach((it, i) => { if (Array.isArray(it))
        put(top[i], it); });
    for (const b of boxes.slice(bi))
        b.remove();
}
/** Partition `el` (a clipped view an exempt child has arrived in, or flagged in). */
function partition(el) {
    if (!PARTITIONED.has(el)) {
        PARTITIONED.add(el);
        if (el.style.overflow === "clip")
            BOX_CLIPPED.add(el);
        el.style.overflow = "";
    }
    layoutPartition(el, flatKids(el).filter((x) => !isBox(x)));
}
export const partitioned = (el) => PARTITIONED.has(el);
/** A child exempt from its parent's clip (`ignoreClip`): it stands on the outer element, between the
 *  clip boxes. Set after its insert: its parent is partitioned now, or again. */
export function setIgnoreClip(el, on) {
    if (on)
        el.dataset.declareIgnoreclip = "1";
    else if (el.dataset.declareIgnoreclip)
        delete el.dataset.declareIgnoreclip;
    else
        return;
    let p = el.parentElement;
    if (p !== null && isBox(p))
        p = p.parentElement;
    if (p !== null && (PARTITIONED.has(p) || (on && (BOX_CLIPPED.has(p) || p.style.overflow === "clip"))))
        partition(p);
}
/** Put a partitioned view's children in this order (the renderer's `order`). */
export function orderPartition(parent, els) {
    const mine = new Set(flatKids(parent));
    layoutPartition(parent, [...els.filter((e) => mine.has(e)), ...[...mine].filter((e) => !els.includes(e))]);
}
/** PLACE A CHILD under its parent's element, before `before` (null: last) — a move when it is there
 *  already. In a partitioned view the children are laid out in order around their clip boxes
 *  (layoutPartition); a pinned child of a pane stands in the order as its frame. A move of a subtree
 *  in the page relayouts it, which resets a native scroller's offset inside it (Chrome) and blurs a
 *  focused field: the offsets are put back and the focus kept, so a window raised from behind keeps
 *  its scrolled interior. */
export function placeChild(parent, el, before) {
    // a partitioned view (or a clipped one an exempt child arrives in): its children in order, laid out
    if (PARTITIONED.has(parent) || (el.dataset.declareIgnoreclip === "1" && (BOX_CLIPPED.has(parent) || parent.style.overflow === "clip"))) {
        if (!PARTITIONED.has(parent))
            partition(parent);
        const flat = flatKids(parent).filter((x) => x !== el && !isBox(x));
        const i = before === null ? -1 : flat.indexOf(before);
        flat.splice(i < 0 ? flat.length : i, 0, el);
        layoutPartition(parent, flat);
        afterPlaced(el, parent);
        return;
    }
    const target = parent;
    const inFrame = (x) => x.parentElement?.dataset.declareScrollframe !== undefined && x.parentElement.parentElement === target ? x.parentElement : x;
    const beforeEl = before === null ? null : inFrame(before);
    const moving = inFrame(el);
    // already there: no move (a move relayouts the subtree and costs focus care)
    if (moving.parentElement === target && (beforeEl !== null && beforeEl.parentElement === target ? moving.nextElementSibling === beforeEl : moving === target.lastElementChild))
        return;
    const at = beforeEl !== null && beforeEl.parentElement === target ? beforeEl : null;
    // (a subtree not yet in the page — most arrivals — holds no offset and no focus to keep)
    if (!el.isConnected)
        target.insertBefore(moving, at);
    else {
        const leaf = el.firstElementChild === null;
        const scrollers = el.dataset.declareScroll ? [el] : [];
        if (!leaf)
            el.querySelectorAll("[data-declare-scroll]").forEach((x) => scrollers.push(x));
        const saved = scrollers.map((x) => [x, x.scrollLeft, x.scrollTop]);
        keepingFocus(el, () => target.insertBefore(moving, at));
        for (const [x, l, t] of saved) {
            if (x.scrollLeft !== l)
                setLeft(x, l);
            if (x.scrollTop !== t)
                setTop(x, t);
        }
    }
    afterPlaced(el, target);
}
/** What a child's arrival asks of what it arrived in. */
function afterPlaced(el, target) {
    // an ignoreScroll child's realization depends on the ancestry it just gained — resolved now the
    // context exists, with any pinned element of its tree that waited for the tree to reach the page
    if (el.dataset.declareIgnorescroll !== undefined)
        realizeIgnoreScroll(el);
    if (PIN_PENDING.size > 0 && el.isConnected)
        for (const p of [...PIN_PENDING])
            if (p.isConnected)
                realizeIgnoreScroll(p);
    // a child arriving in a pane can put content after a pinned child's frame
    if (target.dataset.declareScroll !== undefined && target.querySelector(":scope > [data-declare-scrollframe]") !== null)
        restackFrames(target);
    if (PROMOTED.size > 0) {
        unpromoteCovered();
        if (el.matches(LAYER_WOULD_CHANGE) || (el.firstElementChild !== null && el.querySelector(LAYER_WOULD_CHANGE) !== null))
            unpromoteAbove(el);
    }
}
/** Its writing direction ("ltr", "rtl", "auto"; anything else: inherited). */
export function setDirection(el, d) {
    if (d === "ltr" || d === "rtl" || d === "auto")
        el.dir = d;
    else
        el.removeAttribute("dir");
}
/** How it blends with what is behind it. The schema's camelCase token is CSS's hyphenated spelling
 *  (colorDodge → color-dodge). mix-blend-mode is the §4.1 ruling natively: the element blends as a
 *  unit (children included) against the backdrop within its nearest isolating ancestor — and the
 *  boundaries CSS would not make on its own (the app root, a scroller) isolate explicitly. */
export function setBlend(el, mode) {
    el.style.mixBlendMode = mode === "normal" ? "" : mode.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
    if (mode !== "normal")
        unpromoteAbove(el);
}
/** What is behind it, filtered (frost): compositor-native. Its own radius or path clip bounds the
 *  sample; backdrop-filter isolates, as a frosted view is an offscreen group on the canvas too; the
 *  -webkit- twin carries Safari. `tint` is an SVG colour matrix the document registers once. */
export function setBackdrop(el, spec) {
    const v = spec === null ? "" : filterCss(spec, 1, (c) => tintFilterRef(el.ownerDocument, c));
    const st = el.style;
    st.backdropFilter = v;
    st.webkitBackdropFilter = v;
}
/** Its own paint, filtered. */
export function setFilter(el, list) {
    el.style.filter = list === null ? "" : filterCss(list, 1, (c) => tintFilterRef(el.ownerDocument, c));
}
/** A view that moves on consecutive frames gets a layer of its own while it
 *  moves, so the browser moves its pixels instead of re-rasterizing what it
 *  passes over: a dragged card with a shadow re-rasterized the page's layer
 *  ~900 times in 3 s, and none promoted, at the same time to display (headed
 *  Chrome, 2026-10-29). Released once it rests, so text returns to the page's
 *  own paint. A layer is a stacking context and a containing block, which a
 *  plain view is not: a blend inside would blend only within it (a plain view
 *  does not isolate, compositing.md §4.1) and a fixed view inside would be
 *  placed against it. So a view holding either is not promoted, and one that
 *  gains either is released (`unpromoteAbove`). And only a view with nothing
 *  painted after it is promoted: under other views, Chrome gave each one over
 *  it a layer too, and 7–13% of frames never reached the screen (headed, 120 Hz);
 *  over them, none were lost. A view painted over later gives its layer back. */
const PROMOTED = new Map(); // → when it last moved
/** when it last moved, in how many frames running (each within 100 ms of the last),
 *  and when it was last found not to want a layer */
const MOVES = new WeakMap();
const LAYER_WOULD_CHANGE = '[style*="mix-blend-mode"], [style*="position: fixed"]';
let restTimer = null;
let frameMovedAt = -1, movedInFrame = 0;
function noteMoved(el) {
    // a driven clock's steps are not frames on a screen: a layer for them would
    // depend on how fast the machine ran the steps, never on what moved
    if (typeof performance === "undefined" || sharedClock.driven)
        return;
    const now = performance.now();
    if (PROMOTED.has(el)) {
        PROMOTED.set(el, now);
        return;
    }
    const m = MOVES.get(el);
    if (m === undefined || now - m.t > 100) {
        MOVES.set(el, { t: now, n: 1, no: -Infinity });
        return;
    }
    if (now - m.t < 4)
        return; // the same frame: x and y, or two writes in one settle
    m.t = now;
    // three frames running: moving, not placed and then moved once. A "no" stands
    // for 250 ms: the answer walks the tree, and a layer is a painting cost, never
    // what is drawn, so asking a little late changes nothing on screen
    if (++m.n < 3 || now - m.no < 250)
        return;
    // when many views move in one frame (a grid zooming, a map scrubbing), a layer
    // each would be wrong anyway: past the first sixteen in a frame, the answer is no
    if (now - frameMovedAt > 8) {
        frameMovedAt = now;
        movedInFrame = 0;
    }
    if (++movedInFrame > 16) {
        m.no = now;
        return;
    }
    if (el.style.willChange !== "" || !paintedLast(el) || el.querySelector(LAYER_WOULD_CHANGE) !== null) {
        m.no = now;
        return;
    }
    el.style.willChange = "transform";
    PROMOTED.set(el, now);
    restTimer ??= platformTimeout(releaseRested, 250); // the platform's time: a harness's clock does not rest it
}
function release(el) {
    if (el.style.willChange === "transform")
        el.style.willChange = "";
    PROMOTED.delete(el);
}
function releaseRested() {
    const now = performance.now();
    for (const [el, t] of PROMOTED)
        if (now - t > 500 || !el.isConnected)
            release(el);
    restTimer = PROMOTED.size === 0 ? null : platformTimeout(releaseRested, 250);
}
function unpromoteAbove(el) {
    for (const [m] of PROMOTED)
        if (m !== el && m.contains(el))
            release(m);
}
/** Nothing paints after it: it is the last shown child of its parent, and so
 *  is each element above it, up to the App's own. */
function paintedLast(el) {
    for (let e = el; e.dataset.declareApp === undefined;) {
        for (let s = e.nextElementSibling; s !== null; s = s.nextElementSibling)
            if (s.style.display !== "none")
                return false;
        const p = e.parentElement;
        if (p === null)
            return false;
        e = p;
    }
    return true;
}
/** Something now paints after a promoted view: it gives its layer back. */
function unpromoteCovered() {
    for (const [m] of PROMOTED)
        if (!paintedLast(m))
            release(m);
}
/** Fingers down on the page, and where the pointer last was: Safari's gesture
 *  events carry no point of their own, and on a touch screen are left to the touch path. */
let touchesDown = 0;
const lastPointerClient = { x: 0, y: 0 };
let touchesWatched = false;
function watchTouches() {
    if (touchesWatched || typeof window === "undefined")
        return;
    touchesWatched = true;
    window.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch")
        touchesDown++; }, { capture: true, passive: true });
    const up = (e) => { if (e.pointerType === "touch")
        touchesDown = Math.max(0, touchesDown - 1); };
    window.addEventListener("pointerup", up, { capture: true, passive: true });
    window.addEventListener("pointercancel", up, { capture: true, passive: true });
    window.addEventListener("pointermove", (e) => { lastPointerClient.x = e.clientX; lastPointerClient.y = e.clientY; }, { capture: true, passive: true });
}
// ── scroll-driven animation helpers (DomSurface.setScrollPlan) ──
let planCount = 0;
let scrollDriven = null;
function scrollDrivenSupported() {
    if (scrollDriven === null)
        scrollDriven = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("animation-timeline: scroll()");
    return scrollDriven;
}
const SHEETS = new WeakMap();
function sheetFor(doc) {
    let s = SHEETS.get(doc);
    if (s === undefined) {
        const style = doc.createElement("style");
        style.dataset.declareScroll = "keyframes";
        doc.head.appendChild(style);
        s = { sheet: style.sheet, names: [] };
        SHEETS.set(doc, s);
    }
    return s;
}
function dropKeyframes(el, name) {
    const s = sheetFor(el.ownerDocument);
    const i = s.names.indexOf(name);
    if (i >= 0) {
        s.sheet.deleteRule(i);
        s.names.splice(i, 1);
    }
}
function setKeyframes(el, name, body) {
    dropKeyframes(el, name);
    const s = sheetFor(el.ownerDocument);
    s.sheet.insertRule(`@keyframes ${name}{${body}}`, s.names.length);
    s.names.push(name);
}
const TIMELINE_IDS = new WeakMap();
let timelineCount = 0;
function timelineId(el) {
    let id = TIMELINE_IDS.get(el);
    if (id === undefined) {
        id = ++timelineCount;
        TIMELINE_IDS.set(el, id);
    }
    return id;
}
/** The timeline of a pane's scroll along an axis: the page's own for the App;
 *  else a name the pane's element declares for its descendants. */
function paneTimeline(pane, axis) {
    const v = pane;
    const isApp = !(v.parent != null && typeof v.parent === "object" && "$surface" in v.parent);
    if (isApp)
        return `scroll(root ${axis})`;
    const el = v.$surface?.element;
    if (el === undefined)
        return `scroll(nearest ${axis})`;
    const id = timelineId(el);
    el.style.setProperty("scroll-timeline", `--declare-pane-${id}-y y, --declare-pane-${id}-x x`);
    return `--declare-pane-${id}-${axis}`;
}
export class DomSurface {
    element;
    /** package-private: the rich-text flow module (dom-rich.ts) owns these four —
     *  the flowing content element, the observer watching its height, and the two
     *  callbacks a flow reports through (`onRichSlots` is set per setRichContent;
     *  undefined for content with no inline views). */
    richEl = null;
    richObserver = null;
    onRichResize;
    onRichSlots;
    /** package-private: a mask stencil's users read these (applyMask) */
    imgEl = null;
    /** package-private: a mask stencil reads these too (dom-effects imagePaintRect) */
    stretch = "none";
    alignX = "center";
    alignY = "center";
    setImageAlign(ax, ay) {
        this.alignX = ax;
        this.alignY = ay;
        if (this.imgEl !== null) {
            this.applyStretch();
            this.applyTint();
        }
    }
    fillV = null;
    /** `adopt`: a view's own element, already styled as one by the DOM renderer's sheet (`.dk`): the
     *  surface takes it over in place, so a view keeps one element for its life. */
    constructor(adopt) {
        if (adopt !== undefined) {
            DOM_SURFACE.set(adopt, this);
            this.element = adopt;
            return;
        }
        const el = document.createElement("div");
        DOM_SURFACE.set(el, this);
        const s = el.style;
        // Absolute + a zeroed box so x/y/width/height map 1:1 to the view's
        // geometry; each surface is a positioning context for its children.
        s.position = "absolute";
        s.left = "0px";
        s.top = "0px";
        s.margin = "0";
        s.padding = "0";
        s.border = "0";
        s.boxSizing = "border-box";
        // Input is opt-in (setInput): a surface without a sink must be
        // transparent to the pointer, exactly like the canvas hit walk skipping
        // a sink-less view, so the native hit-test and the walk resolve the
        // same target for the same point.
        s.pointerEvents = "none";
        this.element = el;
    }
    /** The view-model frame (setWidth/setHeight, verbatim) — the ROOT element
     *  may realize LARGER than it along a declared scroll axis (applyRootSize). */
    /** package-private: a mask stencil's bitmap reads its box (dom-effects.ts) */
    frameW = 0;
    frameH = 0;
    /** ROOT only, stamped by attachRoot: this app is an EMBEDDED island in a
     *  host page — its gesture default is `manipulation`, never the geometry
     *  read (refreshTouchAction). */
    embeddedRoot = false;
    /** The app's language (App.language), kept until the root knows whether it
     *  is the page or embedded in one (attachRoot). */
    language = "";
    setLanguage(lang) { this.language = lang; this.applyLanguage(); }
    /** A page's language is the <html> element's; an embedded app's, its own root's. */
    applyLanguage() {
        if (!this.isRoot || this.language === "")
            return;
        if (this.embeddedRoot)
            this.element.lang = this.language;
        else
            this.element.ownerDocument.documentElement.lang = this.language;
    }
    /** This surface is an app's root (attachRoot stamps it, with the
     *  `data-declare-app` mark other code reads off the DOM). */
    isRoot = false;
    /** Mark this surface as the app's root and realize it as one at once: a frame
     *  and a page extent that arrived before mount (an App whose size was known at
     *  build) are applied now, since nothing may change them afterwards. */
    becomeRoot() {
        this.isRoot = true;
        this.paintPage();
        this.applyRootSize();
        this.refreshTouchAction();
    }
    // ── Box decoration: CSS properties as PAINT PRIMITIVES — background (a color
    // or a linear gradient), border-radius (one value or four corners), and
    // box-shadow (the drop shadow, the inset ring, and one inset band per side of
    // a four-sided stroke) — never a canvas, at any size (decorate). The value
    // painted is always the one resolved value the attribute system produced —
    // no selector, no cascade, no CSS *model* anywhere. Cross-backend identity is
    // pinned by the suite.
    /** The color a scrolling pane's browser-drawn scrollbar stands on — the pane's own fill, or what is
     *  painted behind it (view.ts syncScrollGround); null: nothing solid, and the page's scheme stands. */
    setScrollGround(f) {
        this.element.style.colorScheme = f === null ? "" : luminanceOf(f) < 0.4 ? "dark" : "light";
    }
    /** The fill, as the view's features need it (the DOM renderer paints the box itself): a field's
     *  color scheme follows it, and a top-level root's fill is the page's own. */
    noteFill(f) {
        this.fillV = f;
        this.paintPage();
    }
    /** The page-behind-the-app paint follows a LIVE fill: a top-level app whose fill is a constraint
     *  (the weather app's sky tone) re-tints Safari's own bands — the status area, the collapsed
     *  toolbar — which take their color from the page background. `theme-color` rides along: it is
     *  Apple's DESIGNED channel for the browser-chrome color, and where the background is only
     *  sampled-with-a-wash, the meta is honored as the chrome's own tone (and tracked live). Top-level
     *  roots only; an embedded island must not touch the shared page. */
    paintPage() {
        const f = this.fillV;
        if (!this.isRoot || f === null || isGradient(f))
            return;
        const css = colorToCss(f);
        const doc = this.element.ownerDocument;
        // (a root not yet in its host cannot say whose it is: attachRoot paints the page for one that is the page's)
        if (doc.body === null || !this.element.isConnected || this.element.closest("[data-declare-embed]") !== null)
            return;
        doc.documentElement.style.background = css;
        doc.body.style.background = css;
        let tc = doc.querySelector('meta[name="theme-color"]');
        if (tc === null) {
            tc = doc.createElement("meta");
            tc.name = "theme-color";
            doc.head.appendChild(tc);
        }
        tc.content = css;
    }
    /** Whether its children are partitioned around clip boxes (PARTITIONED): its own overflow is then
     *  the boxes'. */
    get clipBox() { return PARTITIONED.has(this.element); }
    /** The content inset (`View.padding`), realized as the element's own CSS
     *  padding — for the scroll extent and for nothing else.
     *
     *  The origin shift is NOT this: every child is absolutely positioned, and
     *  an abs child's containing block is the PADDING BOX, so `left: 0` would
     *  sit outside the inset — exactly the CSS-style split the language refuses.
     *  view.ts shifts each child's own x/y on its way to `setX`/`setY` instead,
     *  which is why this call can be about the one thing CSS does get right
     *  here: with `box-sizing: border-box` the element's size is unchanged, the
     *  background still covers the padding box (paint does not move), and the
     *  scrollable overflow area of a scroll container is expanded by its
     *  END-SIDE padding — so a padded scroller stops a full bottom inset past
     *  its last child instead of flush against it. */
    setPadding(inset) {
        const [t, r, b, l] = insetSides(inset);
        this.element.style.padding = t === 0 && r === 0 && b === 0 && l === 0
            ? "0" : `${t}px ${r}px ${b}px ${l}px`;
        this.element.querySelectorAll(":scope > [data-declare-scrollframe]").forEach((frame) => seatScrollFrame(frame, this.element));
    }
    /** A padded scroller's range (backend.ts setContentExtent): the browser's
     *  scrollable overflow counts the end padding only for in-flow content, and
     *  every child here is absolutely placed, so the strut below carries the
     *  whole extent the view computed, insets included. */
    extentStrut = null;
    setContentExtent(w, h) {
        this.extentStrut = w === null || h === null ? null : { w, h };
        this.applyStrut();
    }
    /** ROOT only (backend.ts): the App's reactive content extent. The page
     *  realization sizes the root ELEMENT to max(frame, extent) along each
     *  declared scroll axis — the box itself is the scroll range and the
     *  document scrolls it natively — and refreshes the gesture default. */
    setPageExtent(w, h) {
        if (this.extentW === w && this.extentH === h)
            return;
        this.extentW = w;
        this.extentH = h;
        if (this.isRoot) {
            this.applyRootSize();
            this.refreshTouchAction();
        }
    }
    extentW = 0;
    extentH = 0;
    /** Realize the ROOT element's box: the model frame, stretched to the
     *  content extent along a declared scroll axis (the page realization —
     *  the element IS the scroll range; `overflow: clip` everywhere else keeps
     *  exact frame containment with no per-axis overflow pairs). The view
     *  MODEL's width/height are untouched — this is realization only. */
    applyRootSize() {
        const el = this.element;
        const w = this.scrollXOn ? Math.max(this.frameW, this.extentW) : this.frameW;
        const h = this.scrollYOn ? Math.max(this.frameH, this.extentH) : this.frameH;
        el.style.width = w + "px";
        el.style.height = h + "px";
    }
    /** The write half of scrollY/scrollX: drive the element's own native offset.
     *  The browser clamps to the scrollable range itself; the half-pixel guard
     *  breaks the mirror echo (scroll event → attribute → push → here). The
     *  offset is REMEMBERED whether or not the write lands, because a hidden
     *  element takes neither the write nor an honest read (setVisible). */
    // A GLIDE on the DOM is the browser's own smooth scroll: the compositor
    // drives it (no JS on the path, cancelled by a user gesture) — native feel,
    // the platform's curve and duration; `glide.duration`/`easing` are hints the
    // DOM cannot honor exactly (documented: platform motion, not an Animator).
    scrollToY(v, glide) {
        const el = this.element;
        want(el).y = v;
        const t = wantY(el, v); // Infinity resolves against the range NOW (and again on show)
        const behavior = glide ? "smooth" : "auto";
        // THE PAGE REALIZATION has no scroll box of its own: a top-level App root
        // wears `overflow: clip` and is SIZED to its content, so the document
        // scrolls it (applyScrollStyle's root branch) and `scrollTop` on the
        // element is inert. Drive the page instead — the same surface method, the
        // regime underneath it differs. (An EMBEDDED root does own a scroll box,
        // and takes the ordinary path.)
        const page = this.pageScroller();
        if (page !== null) {
            if (Math.abs(page.scrollY - t) > 0.5) {
                if (!this.embeddedRoot)
                    pageScrollWatch()?.program();
                if (!glide)
                    programScrolls(this.pageScrollTarget(), t, page.scrollX);
                page.scrollTo({ top: t, left: page.scrollX, behavior });
            }
            // the box's rule, below, for the window: a page with no room to go there
            // clamps the request and sends no scroll event, and the model kept an
            // offset the page never took (hits landed that far off). Once the update
            // is over, so the page's height is current, report what it took.
            if (!glide)
                queueMicrotask(() => {
                    const w = want(el).y;
                    if (w !== undefined && Math.abs(page.scrollY - w) > 0.5)
                        this.scrollReport?.(page.scrollY);
                });
            return;
        }
        if (Math.abs(el.scrollTop - t) > 0.5) {
            this.scrollWatch?.program();
            if (glide)
                el.scrollTo({ top: t, behavior });
            else
                setTop(el, t);
        }
        // A box not in the page yet, or not laid out, takes no offset at all: a pane a deep link opens
        // is written as the program is built and joins the page after. It is put back on the next
        // frames, before they paint, as soon as it can take it.
        if (!glide && el.clientHeight === 0) {
            this.laterY();
            return;
        }
        // The box clamps a request past either end, and the model learns the
        // offset it really took from the scroll event — which a request the box
        // was already clamped to never sends, and which not every engine delivers
        // before the next read. Say it: the model never holds an offset the box
        // cannot show. Short of the request, though, the box may only be behind:
        // geometry the same update computed (a virtualized block's estimated
        // extent) reaches the element after this write. Try again once the update
        // is over, and report what the box takes then.
        if (!glide && el.clientHeight > 0 && Math.abs(el.scrollTop - v) > 0.5) {
            if (el.scrollTop >= t) {
                this.scrollReport?.(el.scrollTop);
                return;
            }
            queueMicrotask(() => {
                const w = want(el).y;
                if (w === undefined)
                    return;
                const again = wantY(el, w);
                if (Math.abs(el.scrollTop - again) > 0.5)
                    setTop(el, again);
                if (el.clientHeight > 0 && Math.abs(el.scrollTop - w) > 0.5)
                    this.scrollReport?.(el.scrollTop);
            });
        }
    }
    /** The wanted offset put back once the box can take it (a few frames at most: a box hidden for
     *  longer takes it when it is shown, reassertScroll). */
    laterY(tries = 30) {
        requestAnimationFrame(() => {
            const el = this.element, w = SCROLL_WANT.get(el);
            if (w === undefined || w.y === undefined)
                return;
            if (!el.isConnected || el.clientHeight === 0) {
                if (tries > 1)
                    this.laterY(tries - 1);
                return;
            }
            const t = wantY(el, w.y);
            if (Math.abs(el.scrollTop - t) > 0.5) {
                this.scrollWatch?.program();
                setTop(el, t);
            }
            if (w.y !== Infinity && Math.abs(el.scrollTop - w.y) > 0.5)
                this.scrollReport?.(el.scrollTop);
        });
    }
    reassertScroll() {
        if (!SCROLL_WANT_ANY)
            return;
        reassertScroll(this.element);
        // the page root's offset is the window's: its scrollTop is inert
        const w = SCROLL_WANT.get(this.element);
        if (w !== undefined && this.pageScroller() !== null) {
            if (w.y !== undefined)
                this.scrollToY(w.y);
            if (w.x !== undefined)
                this.scrollToX(w.x);
        }
    }
    scrollToX(v, glide) {
        const el = this.element;
        want(el).x = v;
        const t = wantX(el, v);
        const behavior = glide ? "smooth" : "auto";
        const page = this.pageScroller();
        if (page !== null) {
            if (Math.abs(page.scrollX - t) > 0.5) {
                if (!glide)
                    programScrolls(this.pageScrollTarget(), page.scrollY, t);
                page.scrollTo({ top: page.scrollY, left: t, behavior });
            }
            return;
        }
        if (Math.abs(el.scrollLeft - t) > 0.5) {
            if (glide)
                el.scrollTo({ left: t, behavior });
            else
                setLeft(el, t);
        }
        if (!glide && el.clientWidth > 0 && Math.abs(el.scrollLeft - v) > 0.5)
            this.scrollXReport?.(el.scrollLeft); // scrollToY's rule
    }
    /** A top-level App that scrolls the page is a document, and the page gives
     *  the platform's elastic feedback at its ends. One that declares
     *  `scrolls = none` is an application whose panes scroll and whose window
     *  does not, so the page never bounces: Safari otherwise rubber-bands a
     *  page that fits the window, moving the whole app under the pointer. */
    pageBounce() {
        if (this.pageScroller() === null || this.embeddedRoot)
            return;
        const doc = this.element.ownerDocument;
        const v = this.scrollYOn ? "" : "none";
        doc.documentElement.style.overscrollBehaviorY = v;
        doc.body.style.overscrollBehaviorY = v;
    }
    /** The window a TOP-LEVEL app root scrolls through, or null for anything
     *  that owns a scroll box (a pane, an embedded root). */
    pageScroller() {
        const el = this.element;
        if (!this.isRoot)
            return null;
        // an EMBEDDED root is realized as a page's is, sized to its content: the box that holds it
        // pans it (an island's box, engine/islands.ts) and is its window
        if (this.embeddedRoot) {
            const box = pansRoot(el);
            return box === null ? null : boxAsWindow(box);
        }
        return el.ownerDocument.defaultView;
    }
    /** What the scroll events of that window come from: the document, or the box that pans an embedded root. */
    pageScrollTarget() { return (this.embeddedRoot ? pansRoot(this.element) : null) ?? this.element.ownerDocument; }
    scrollIntoView(align = "start", smooth = false, inset = 0) {
        // Native walks the scrollable ancestors (document included) and does the
        // offset math; block:start aligns the view to the top (the click-to-jump
        // index), block:nearest moves the minimum distance (the focus reveal).
        // align drives BOTH axes: block for a vertical scroller, inline for a
        // horizontal one — so "nearest" reveals minimally and "start" pins the
        // element to the container's leading edge (a Miller strip's left). smooth animates.
        // `inset` — land short of the top, clearing fixed chrome (location.md
        // §0.5.4). The inline axis and the program's mark: revealElement.
        revealElement(this.element, align, smooth, inset);
    }
    /** Rich text measures ASYNCHRONOUSLY here — the ResizeObserver in
     *  setRichContent reports the flowed height after layout (§12.1's measured
     *  mechanism). The reveal machinery holds anchored arrivals while any
     *  flow's measurement is outstanding (location.md §0.5.3). */
    get deferredRichMeasure() { return typeof ResizeObserver !== "undefined"; }
    /** The linked view's REAL anchor (location.md §0.4): an `<a href>` overlay
     *  filling the box — a sibling-overlay above the content, never a wrapper,
     *  so interactive children stay valid HTML (the ruled card pattern). It buys
     *  the native contract: status-bar preview on hover, ⌘/middle-click
     *  open-in-tab, right-click copy-link. A PLAIN left click is
     *  preventDefault-ed — the input walk owns routing and follows the
     *  reference; modified clicks belong to the browser (the rich-text link
     *  rule, applied to views). The scheme allowlist is enforced HERE, at
     *  emission — a disallowed href never enters the document, so the native
     *  paths that bypass follow stay shut. `linkBase` (set by the backend for
     *  EMBEDDED apps, §0.9) prefixes fragment refs with the app's own program
     *  URL so copy-link copies the truth; null = this document's own page. */
    linkBase = null;
    setScrollbar(on) {
        const el = this.element;
        if (on) {
            delete el.dataset.declareNobar;
            return;
        }
        ruleNoScrollbar(el.ownerDocument);
        el.dataset.declareNobar = "";
    }
    /** `within` is the canvas path's concern; the flow scrolls its heading (dom-rich.ts). */
    revealRichAnchor(slug, _within, inset = 0) {
        return revealAnchorIn(this, slug, inset);
    }
    // Which axes this surface scrolls (the `scrolls` enum, per axis). The two
    // setters below each own one axis and share this state so `both` composes:
    // the overflow/touch-action/containment styling is recomputed from the pair.
    scrollYOn = false;
    scrollXOn = false;
    /** Reconcile the scroller styling with the axis pair. A scrolling axis is
     *  native `auto` (the OS overlay scrollbar, momentum, edge bounce); the
     *  other axis of a scroller is `hidden` (out of frame — the axis rule);
     *  no axes = not a scroller at all.
     *
     *  THE CROSS AXIS BELONGS TO THE ENCLOSING REGIME (ruled 2026-07-31). Both
     *  gesture properties here are per-axis facts, and both used to be written
     *  as if the DECLARED axis were the only one that existed:
     *
     *    - `touch-action` is `manipulation` — pan on BOTH axes plus pinch (the
     *      concise spelling of `pan-x pan-y pinch-zoom`). The old
     *      `pan-<declared> pinch-zoom` forbade panning on the undeclared axis
     *      outright, which is the very mistake the old comment here already
     *      named for the other gesture ("plain `pan-y` would silently forbid
     *      the user's pinch — a claim nobody made"): the cross axis was the
     *      same claim nobody made. Measured on the desktop (2026-07-31): a
     *      `scrolls = y` Files column inside an 800px stage on a 402px phone
     *      forbade the horizontal pan that was the ONLY way to reach the rest
     *      of the stage. Permitting both lets the browser route each axis to
     *      the nearest ancestor that scrolls it — which IS scroll chaining.
     *    - `overscroll-behavior` is per-axis too: `contain` on the axes this
     *      pane actually scrolls (the keeps-to-its-frame ruling — its own
     *      rubber-band, never a flash of the page behind), `auto` on the axis
     *      it does not, where there is no scroll of its own to contain and
     *      `contain` only severed the outer regime.
     *
     *  Double-tap zoom stays retired (`manipulation` excludes it), matching the
     *  root default — a separate question from the axis one. */
    applyScrollStyle() {
        const el = this.element;
        if (this.isRoot) {
            // THE PAGE REALIZATION (ruled 2026-07-29, v3 after WebKit measurement):
            // the App is the outermost view, so its scroll regime IS the browser's
            // own page scroll — never a pane. Realization: the root ELEMENT sizes
            // itself to max(frame, content extent) along each declared scroll axis
            // (applyRootSize) — the box itself is the scroll range, so the document
            // scrolls a plain tall element natively, with the browser's physics,
            // memory, and full gesture tier (the measured mid-scroll pinch upgrade
            // lives only here). `overflow: clip` stays on ALWAYS — the App's
            // definitional containment, exact at the frame on every non-scroll
            // axis, uniformly supported (the per-axis `clip`+`visible` pair is
            // spec'd but WebKit collapsed it and the page lost its scroll —
            // measured on iPad, 2026-07-29). Fixed chrome (ignoreScroll) escapes
            // ancestor overflow clipping by the platform's own containing-block
            // rule. Pane trappings are actively removed: attach ran before the
            // root was stamped, so the element may carry them from the pane branch.
            el.style.overflow = "clip";
            el.style.overscrollBehavior = "";
            delete el.dataset.declareScroll;
            // The App root ISOLATES blending (compositing.md §4.1): nothing inside
            // blends against the page behind an embedded island. CSS gives the
            // root no stacking context by default, so say it.
            el.style.isolation = "isolate";
            this.applyRootSize();
            pointerTarget(el); // the pointer back to the sink-derived state
            this.refreshTouchAction(); // the root default owns the gesture surface
            this.pageBounce();
            return;
        }
        const any = this.scrollYOn || this.scrollXOn;
        el.style.overflowY = this.scrollYOn ? "auto" : any ? "hidden" : "";
        el.style.overflowX = this.scrollXOn ? "auto" : any ? "hidden" : "";
        // a box clip outlives the scroll: clearing the axes cleared it too
        if (!any && BOX_CLIPPED.has(el) && !this.clipBox)
            el.style.overflow = "clip";
        // A scroller's content group ISOLATES blending (compositing.md §4.1) —
        // CSS overflow alone creates no stacking context, so a `multiply` child
        // would blend right through the pane. Declaration order is already paint
        // order here (absolute children, no z-index), so the new context cannot
        // reorder anything; the perceptual suite pins that.
        el.style.isolation = any ? "isolate" : "";
        const ob = el.style;
        if (any) {
            el.dataset.declareScroll = "1"; // a native scroller — its offset is preserved across a DOM move (placeChild)
            ob.overscrollBehavior = ""; // clear any shorthand from a previous axis pair
            ob.overscrollBehaviorX = this.scrollXOn ? "contain" : "auto";
            ob.overscrollBehaviorY = this.scrollYOn ? "contain" : "auto";
            if (CLAIM.delete(el))
                NEAR?.unobserve(el);
            setTouchAction(el, paneTouchAction(el));
            this.touchActionWritten = null;
            // A scroll container takes the pointer and the wheel (pointerTarget; its
            // children stay inert, so clicks still resolve to the sink under the
            // pointer). Native wheel then drives the box directly: abs children DO
            // register scrollable overflow, so the browser scrolls, momentums, and
            // rubber-bands with no manual offset math.
            pointerTarget(el);
        }
        else {
            el.style.colorScheme = "";
            ob.overscrollBehavior = "";
            ob.overscrollBehaviorX = "";
            ob.overscrollBehaviorY = "";
            el.style.pointerEvents = "";
            delete el.dataset.declareScroll;
            pointerTarget(el); // the view's own rule again
            this.touchActionWritten = null;
            this.refreshTouchAction(); // back to whatever this view's own claim says
        }
    }
    scrollListener;
    scrollReport;
    scrollXReport;
    setScroll(on, onScroll, onScrolling) {
        const el = this.element;
        this.scrollYOn = on;
        if (on) {
            if (this.scrollListener === undefined) {
                // Mirror the browser's offset back into the view's reactive `scrollY`:
                // fires for wheel, touch, momentum, scrollbar-drag, and programmatic
                // scrollTop alike — the one bridge the runtime needs. An UNRENDERED
                // box is not an authority on its own offset, though: hiding a scroller
                // makes Chrome zero it and announce that as a scroll, which would
                // overwrite the model with a number the user never scrolled to (the
                // reciprocal of the write a hidden pane refuses — see setVisible).
                // The `userScrolling` fact — the user's scroll, start to finish — is
                // watchScrolling's (below), shared with the page scroll (boot.ts).
                // The watcher hears each scroll FIRST: the offset the mirror reports
                // must arrive already knowing whose scroll it is, or the settle it
                // starts takes a finger's scroll for rest and writes against it.
                if (onScrolling !== undefined)
                    this.scrollingReport = onScrolling;
                this.syncScrollWatch();
                this.scrollReport = onScroll;
                this.scrollListener = () => { if (el.clientHeight > 0)
                    onScroll(el.scrollTop); };
                el.addEventListener("scroll", this.scrollListener, { passive: true });
            }
        }
        else if (this.scrollListener !== undefined) {
            el.removeEventListener("scroll", this.scrollListener);
            this.syncScrollWatch(); // kept while the other axis still scrolls
            this.scrollListener = undefined;
            this.scrollReport = undefined;
        }
        this.applyScrollStyle();
    }
    // The `pullY` fact: how far a finger is pulling this pane past its top, while it
    // is. A browser that bounces a pane (iOS) shows the pull itself, as a negative
    // offset; one that doesn't (Chrome, Android) shows nothing, so the finger's own
    // travel past the top is measured instead, with the same resistance a bounce
    // has. Listening is passive: the browser's scrolling is untouched. A pane listens
    // only while a finger that landed in it is down (followPulls), and asks where it is
    // scrolled to only once the finger has come down far enough to have reached the top.
    pullOff;
    setPull(onPull) {
        this.pullOff?.();
        this.pullOff = undefined;
        if (onPull === null)
            return;
        const el = this.element;
        let id = null, anchor = null, last = 0, high = 0, startTop = 0;
        const report = (d) => {
            const v = Math.max(0, Math.round(d * 10) / 10);
            if (v === last)
                return;
            last = v;
            onPull(v);
        };
        const find = (e) => {
            for (let i = 0; i < e.changedTouches.length; i++)
                if (e.changedTouches[i].identifier === id)
                    return e.changedTouches[i];
            return null;
        };
        const start = (e) => {
            if (e.touches.length !== 1) {
                leave();
                return;
            }
            if (id === null) {
                el.addEventListener("touchmove", move, { passive: true });
                el.addEventListener("touchend", end, { passive: true });
                el.addEventListener("touchcancel", end, { passive: true });
            }
            id = e.touches[0].identifier;
            anchor = null;
            high = e.touches[0].clientY;
            // (in the finger's points: a pane drawn smaller is at its top after less travel)
            startTop = el.scrollTop * Math.min(1, el.getBoundingClientRect().height / (el.offsetHeight || 1));
        };
        const move = (e) => {
            if (id === null)
                return;
            const t = find(e);
            if (t === null)
                return;
            // not yet at its top: an ordinary scroll. Measured from the highest the finger has been: going
            // up only scrolls the pane further down, or leaves it where it is when it has no further to go
            if (t.clientY < high)
                high = t.clientY;
            if (anchor === null && t.clientY - high < startTop - 0.5)
                return;
            const top = el.scrollTop;
            if (top <= 0.5 && anchor === null)
                anchor = t.clientY + Math.min(0, top);
            let travel = anchor === null ? 0 : t.clientY - anchor;
            if (travel < 0) {
                anchor = null;
                travel = 0;
            }
            const room = Math.max(1, el.clientHeight);
            const resisted = (1 - 1 / (travel * 0.55 / room + 1)) * room;
            report(Math.max(-top, resisted));
        };
        const end = (e) => {
            if (id !== null && find(e) !== null)
                leave();
        };
        /** The finger is up (or a second one down): nothing is pulled, and nothing listened to. */
        const leave = () => {
            if (id !== null) {
                el.removeEventListener("touchmove", move);
                el.removeEventListener("touchend", end);
                el.removeEventListener("touchcancel", end);
            }
            id = null;
            anchor = null;
            report(0);
        };
        followPulls(el, start);
        this.pullOff = () => {
            PULLS.delete(el);
            if (id !== null)
                leave();
            if (last !== 0) {
                last = 0;
                onPull(0);
            }
        };
    }
    // The `userScrolling` fact's plumbing (setScroll / setScrollX → watchScrolling):
    // one watch per scroller, standing while either axis scrolls — the element's
    // scroll events are the same for both.
    scrollWatch;
    scrollingReport;
    syncScrollWatch() {
        const el = this.element;
        const want = (this.scrollYOn || this.scrollXOn) && this.scrollingReport !== undefined;
        if (want && this.scrollWatch === undefined) {
            this.scrollWatch = watchScrolling(el, this.scrollingReport);
            PANE_WATCH.set(el, this.scrollWatch);
        }
        else if (!want && this.scrollWatch !== undefined) {
            this.scrollWatch.stop();
            PANE_WATCH.delete(el);
            this.scrollWatch = undefined;
        }
    }
    /** Is the user's scroll of this scroller (or of the page, for the root)
     *  finger-driven right now? (scroll-anchor.ts holds corrections then.) */
    userScrollByTouch() { return this.pageScroller() !== null && !this.embeddedRoot ? (pageScrollWatch()?.touchDriven() ?? false) : (this.scrollWatch?.touchDriven() ?? false); }
    scrollbarHeld() { return this.pageScroller() !== null && !this.embeddedRoot ? (pageScrollWatch()?.barHeld() ?? false) : (this.scrollWatch?.barHeld() ?? false); }
    wheelXListener;
    scrollXListener;
    /** `scrollSnap`: the browser's own scroll snapping, its snap areas small
     *  markers at the resting points (the content's own boxes may not start there). */
    snapMarkers = [];
    setScrollSnap(x, y) {
        const el = this.element;
        for (const m of this.snapMarkers)
            m.remove();
        this.snapMarkers = [];
        const axes = x !== null && y !== null ? "both" : x !== null ? "x" : y !== null ? "y" : "";
        el.style.scrollSnapType = axes === "" ? "" : `${axes} mandatory`;
        if (axes === "")
            return;
        const at = (left, top) => {
            const m = el.ownerDocument.createElement("div");
            const st = m.style;
            st.position = "absolute";
            st.left = `${left}px`;
            st.top = `${top}px`;
            st.width = "1px";
            st.height = "1px";
            st.pointerEvents = "none";
            st.opacity = "0";
            st.scrollSnapAlign = "start";
            m.setAttribute("aria-hidden", "true");
            el.appendChild(m);
            this.snapMarkers.push(m);
        };
        if (x !== null)
            for (const p of x)
                at(p, 0);
        if (y !== null)
            for (const p of y)
                at(0, p);
    }
    setScrollX(on, onScroll, onScrolling) {
        const el = this.element;
        this.scrollXOn = on;
        if (onScrolling !== undefined)
            this.scrollingReport = onScrolling;
        this.syncScrollWatch(); // a pane that scrolls only across reports the user's scroll too
        if (on) {
            if (this.wheelXListener === undefined) {
                // Absolute-positioned content: a PLAIN vertical wheel won't drive a
                // horizontal box, so advance scrollLeft ourselves — from a trackpad's
                // horizontal delta or a shift+wheel. A vertical wheel is left alone
                // (it belongs to whatever scrolls vertically here or above).
                this.wheelXListener = (e) => {
                    // a snapping pane is the browser's to scroll: advancing it by hand, a step
                    // per event, has the snapping pull it back after every step
                    if (this.snapMarkers.length > 0 && e.deltaX !== 0)
                        return;
                    const dx = e.deltaX || (e.shiftKey ? e.deltaY : 0);
                    if (dx === 0)
                        return;
                    const before = el.scrollLeft;
                    el.scrollLeft = before + dx;
                    if (el.scrollLeft === before)
                        return;
                    // the native scroll is cancelled below, and with it a wheel's DOWN part: a
                    // diagonal turn over a pane that scrolls both ways moves both (7GUIs run 4:
                    // only the x of a wheel(900, 700) landed)
                    const dy = e.deltaX !== 0 && !e.shiftKey ? e.deltaY : 0;
                    if (dy !== 0)
                        el.scrollTop = el.scrollTop + dy;
                    e.preventDefault();
                };
                el.addEventListener("wheel", this.wheelXListener, { passive: false });
            }
            if (this.scrollXListener === undefined && onScroll !== undefined) {
                // scrollX parity with scrollY, hidden-box guard included.
                this.scrollXReport = onScroll;
                this.scrollXListener = () => { if (el.clientWidth > 0)
                    onScroll(el.scrollLeft); };
                el.addEventListener("scroll", this.scrollXListener, { passive: true });
            }
        }
        else {
            if (this.wheelXListener !== undefined) {
                el.removeEventListener("wheel", this.wheelXListener);
                this.wheelXListener = undefined;
            }
            if (this.scrollXListener !== undefined) {
                el.removeEventListener("scroll", this.scrollXListener);
                this.scrollXListener = undefined;
                this.scrollXReport = undefined;
            }
        }
        this.applyScrollStyle();
    }
    // ── The native RICH-TEXT FLOW lives in dom-rich.ts ──────────────────────────
    // Reachable from one place only (a RichText pushing parsed blocks at the
    // surface beneath it), so it rides only with rich text: declarec substitutes
    // a refusing stub for the whole module when a program names no rich-text
    // class. These four are the seam — the surface carries the state
    // (richEl/richObserver/onRich*), the module does the work.
    get richInlineSlots() { return richInlineSlots; }
    get richBlocks() { return richBlocks; }
    richMetrics() { return richMetrics(this); }
    setRichWidth(width) { return setRichWidth(this, width); }
    setRichClamp(maxLines) { return setRichClamp(this, maxLines); }
    setRichContent(blocks, selectable, width, onResize, onLink, onSlots, linkBase) {
        return setRichContent(this, blocks, selectable, width, onResize, onLink, onSlots, linkBase ?? null);
    }
    /** dom-backend's coalesced iOS selectable-region refresh, reached from the
     *  rich-flow module (its pending list is shared with the plain text leaves). */
    refreshSelectable(el) { refreshSelectableRegion(el); }
    setEmbed(id, view) {
        // An HTML island: the host queries `[data-declare-slot="…"]` and mounts foreign
        // content inside this Declare-sized element; the tenant fills the box (100%), so
        // Declare's width/height constraints drive its size with no coordinate sync.
        const s = this.element.style;
        const el = this.element;
        if (id === "") {
            delete this.element.dataset.declareSlot;
            notifyIslandSlot({ view: ISLVIEW.get(this.element), el: this.element, slot: "" });
            ISLVIEW.delete(this.element);
            // Back to the view's own rule (pointerTarget). (Selection needs no
            // reset — under the subtractive realization nothing was ever written
            // on this box, and an island's interior selects by platform default.)
            s.pointerEvents = "";
        }
        else {
            this.element.dataset.declareSlot = id;
            // the view back-reference the host's childName mirror writes onto, then
            // tell the registered host a slot exists here (mark or re-mark — the env
            // segment rides the slot string, so env changes arrive as re-marks)
            ISLVIEW.set(this.element, view);
            // the FOREIGN tenant's sanctioned handle (islands design): everything a
            // non-Declare tenant may do — get/set/observe/post/onPost — hangs off
            // the island element, built by the Island view itself (duck-typed: no
            // view.ts import from here). The view itself travels in the DISCOVERY
            // EVENT — the __declareView expando retired with the scrub.
            const fh = view?.$foreignHandle;
            if (typeof fh === "function")
                el.__declareIsland = fh.call(view);
            notifyIslandSlot({ view, el: this.element, slot: id });
            // A live foreign surface, not painted UI: its interior owns hits, so an
            // iframe receives clicks whether or not the View has a sink. Selection
            // inside is already the platform's — boxes carry no `user-select` under
            // the subtractive realization, so there is nothing to opt back out of.
            s.pointerEvents = "auto";
        }
    }
    /** Realize this element's gesture CLAIM as its `touch-action` — the language
     *  rule "the browser owns a gesture until a view claims it, and declaring
     *  the handler is the claim", compressed to one CSS property per element:
     *    - the raw touch family → `none` (every finger is the app's; the app
     *      owes its own zoom);
     *    - `onPointerMove` → `pinch-zoom` (the single-finger drag is the app's;
     *      pinch stays the user's — and by the measured one-way ratchet this is
     *      the MINIMUM suppression for the handler to fire at all);
     *    - no claim → inherit, except the APP ROOT's default: `pinch-zoom` for
     *      a clipped (fixed-window) app, `manipulation` (pan + pinch) for one
     *      the browser scrolls — both retire double-tap zoom, which a painted
     *      UI can never concede (two quick taps on a control must not lurch
     *      the page).
     *  A scroll pane owns its own value (applyScrollStyle's `manipulation` —
     *  both axes delegated, the cross axis to the enclosing regime) and is
     *  left alone. */
    refreshTouchAction() {
        const el = this.element;
        if (el.dataset.declareScroll !== undefined)
            return;
        // the claims the view's handlers make (claimedTouchAction); else, a root's default
        let ta = claimedTouchAction(WANTS.get(el));
        if (ta === "" && this.isRoot) {
            // The ROOT default keys on the App's reactive page-scrollability fact
            // (setPageScrollable — geometry, never any attribute): pan stays with
            // the user exactly when the page has somewhere to go; when it doesn't,
            // pan retires — stilling the rubber-band — and pinch stays. Double-tap
            // zoom retires either way: a painted UI never concedes it.
            // TOP-LEVEL only: an EMBEDDED app root (an island in a host page) fits
            // its box, so the geometry default below would read "nothing to
            // scroll", retire pan, and eat every swipe that starts over the island
            // — when the finger belongs to the HOST page's regime. Its default is
            // `manipulation`: pan and pinch stay with the user (chaining to the
            // host page), double-tap zoom retires — a painted UI never concedes
            // it. Declared claims (the branches above) still stand. The fact is
            // attachRoot's own (stamped there): the element is not yet in the host
            // when the attach-time refresh runs, so ancestry can't answer here.
            if (this.embeddedRoot) {
                setTouchAction(el, "manipulation");
                this.touchActionWritten = "manipulation";
                return;
            }
            // pan stays with the user exactly when the page has somewhere to go:
            // the REALIZED root box (frame stretched to content on scroll axes)
            // against the live viewport
            const effW = this.scrollXOn ? Math.max(this.frameW, this.extentW) : this.frameW;
            const effH = this.scrollYOn ? Math.max(this.frameH, this.extentH) : this.frameH;
            const vp = viewportOf(el.ownerDocument);
            ta = effW > vp.w + 1 || effH > vp.h + 1 ? "manipulation" : "pinch-zoom";
        }
        if (ta !== this.touchActionWritten) {
            if (this.isRoot)
                setTouchAction(el, ta);
            else
                setClaim(el, ta);
            this.touchActionWritten = ta;
        }
    }
    /** The touch-action refreshTouchAction last wrote (an element starts with none);
     *  null once a pane's own value replaced it, so the next refresh writes. */
    touchActionWritten = "";
    // ── scroll behaviors (scroll-behavior.ts) ──
    /** The attributes the running scroll plan owns: the element's own writes
     *  for them stand aside while the plan's animation sets them. */
    planOwns = null;
    plan = null;
    planName = "";
    /** The renderer that places this surface's view (engine/dom-renderer.ts): the view's pivot, and
     *  its place and opacity written again when what the plan owns changes. */
    planHost = null;
    /** What the running plan owns, for the renderer's writes to stand aside (null: nothing). */
    planOwned() { return this.planOwns; }
    planOwnsTransform() {
        const o = this.planOwns;
        return o !== null && (o.has("scale") || o.has("scaleX") || o.has("scaleY") || o.has("rotation"));
    }
    /** Run a scroll plan as the platform scrolls: a CSS scroll-driven animation
     *  on the element's own `translate`, `scale`, `rotate` and `opacity`, which
     *  compose with everything else this surface writes. False where the browser
     *  can't (the runtime then draws from the program's values). */
    setScrollPlan(plan) {
        if (plan !== null && !scrollDrivenSupported())
            return false;
        const was = this.planOwns;
        this.plan = plan;
        this.planOwns = plan === null || plan.kind !== "change" ? null : new Set(plan.owned);
        const owns = this.planOwns;
        const changed = (a) => (was?.has(a) ?? false) !== (owns?.has(a) ?? false);
        // hand back, or take over, what the plan owns: the renderer writes the view's place, transform
        // and opacity again, standing aside for what the plan now owns (the values may be the same, so
        // no move would write them)
        if (["x", "y", "scale", "scaleX", "scaleY", "rotation", "opacity"].some(changed))
            this.planHost?.replace();
        this.restylePlan();
        return true;
    }
    /** Write the plan's keyframes and timeline onto the element. */
    restylePlan() {
        const el = this.element, plan = this.plan;
        if (plan === null) {
            if (this.planName !== "") {
                dropKeyframes(el, this.planName);
                this.planName = "";
            }
            el.style.animation = "";
            el.style.removeProperty("animation-timeline");
            el.style.removeProperty("animation-range");
            if (!this.planOwnsTransform())
                el.style.removeProperty("transform-origin");
            return;
        }
        const span = Math.max(plan.to - plan.from, 1e-3);
        const frames = [];
        if (plan.kind === "stay") {
            const prop = plan.axis === "y" ? (v) => `0px ${v}px` : (v) => `${v}px 0px`;
            frames.push(`0%{translate:${prop(plan.shift0)}}`, `100%{translate:${prop(plan.shift1)}}`);
        }
        else {
            const own = plan.owned;
            const P = this.planHost?.pivot() ?? { x: 0, y: 0 };
            for (const smp of plan.samples) {
                const v = smp.values;
                const sx = (v.scale ?? 1) * (v.scaleX ?? 1), sy = (v.scale ?? 1) * (v.scaleY ?? 1);
                const rd = (v.rotation ?? 0) * Math.PI / 180, c = Math.cos(rd), sn = Math.sin(rd);
                // about the pivot: translate = place + P − R·S·P
                const rsx = c * sx * P.x - sn * sy * P.y, rsy = sn * sx * P.x + c * sy * P.y;
                const tx = (own.includes("x") ? (v.x ?? 0) : 0) + P.x - rsx;
                const ty = (own.includes("y") ? (v.y ?? 0) : 0) + P.y - rsy;
                const parts = [`translate:${tx}px ${ty}px`];
                if (sx !== 1 || sy !== 1 || own.includes("scale") || own.includes("scaleX") || own.includes("scaleY"))
                    parts.push(`scale:${sx} ${sy}`);
                if (own.includes("rotation"))
                    parts.push(`rotate:${v.rotation ?? 0}deg`);
                if (v.opacity !== undefined)
                    parts.push(`opacity:${v.opacity}`);
                frames.push(`${(((smp.at - plan.from) / span) * 100).toFixed(4)}%{${parts.join(";")}}`);
            }
            el.style.transformOrigin = "0 0";
        }
        if (this.planName === "")
            this.planName = `declare-scroll-${++planCount}`;
        setKeyframes(el, this.planName, frames.join(""));
        el.style.animation = `${this.planName} 1ms linear both`;
        // the timeline: the passing view's own passage where it encloses this one (in the view tree:
        // this element may not be in the passing view's element yet);
        // else the pane's scroll, over the plan's stretch of it
        const passageEl = plan.kind === "change" && plan.passage !== null ? plan.passage.$surface?.element ?? null : null;
        if (passageEl !== null && plan.kind === "change" && plan.passageEncloses) {
            const name = `--declare-pass-${timelineId(passageEl)}`;
            passageEl.style.setProperty("view-timeline", `${name} ${plan.axis}`);
            el.style.setProperty("animation-timeline", name);
            const cp = plan;
            const pl = Math.max(cp.passTo - cp.passFrom, 1e-3), pct = (n) => ((n - cp.passFrom) / pl * 100).toFixed(4);
            el.style.setProperty("animation-range", `cover ${pct(plan.from)}% cover ${pct(plan.from + span)}%`);
            return;
        }
        el.style.setProperty("animation-timeline", paneTimeline(plan.pane, plan.axis));
        el.style.setProperty("animation-range", `${plan.from}px ${plan.from + span}px`);
    }
    /** Stand above its siblings (a view that ignores the scroll or stays): within
     *  its parent, so it keeps every ancestor's clip, opacity and movement. */
    setOnTop(on) {
        this.element.style.zIndex = on ? ON_TOP_Z : "";
        const p = this.element.parentElement;
        if (on && p !== null && p.style.isolation === "")
            p.style.isolation = "isolate";
        // in a pane's sticky frame, it is the frame that stands above the content
        if (p !== null && p.dataset.declareScrollframe !== undefined && p.parentElement !== null)
            restackFrames(p.parentElement);
    }
    /** `ignoreScroll` (backend.ts): this surface rides its nearest enclosing
     *  scroll FRAME. Realization by altitude, read off the element's ancestry:
     *  under the page regime (the app root), `position: fixed` — pinned to the
     *  viewport, contributing no document extent, exactly the platform's own
     *  meaning; under a pane, the element moves into the pane's STICKY FRAME
     *  (a zero-size in-flow `position: sticky` child of the scroller), which
     *  the compositor holds at the pane's frame origin — no per-frame JS, no
     *  lag. Idempotent; re-run when the root is stamped (attachRoot sweeps). */
    setIgnoreScroll(on) {
        const el = this.element;
        if (on)
            el.dataset.declareIgnorescroll = "1";
        else
            delete el.dataset.declareIgnorescroll;
        realizeIgnoreScroll(el);
    }
    /** The virtual-extent strut (setVirtualExtent) — a zero-width, inert,
     *  invisible child whose height IS the scroll range's floor. */
    strutEl = null;
    strutH = null;
    setVirtualExtent(h) {
        if (h === this.strutH)
            return; // a same-height write per reconcile is a free recalc
        this.strutH = h;
        this.applyStrut();
    }
    /** The strut spans the larger of a windowed list's logical extent and a
     *  padded scroller's content extent; with neither, it is gone. */
    applyStrut() {
        const h = Math.max(this.strutH ?? 0, this.extentStrut?.h ?? 0);
        const w = this.extentStrut?.w ?? 1;
        if (this.strutH === null && this.extentStrut === null) {
            this.strutEl?.remove();
            this.strutEl = null;
            return;
        }
        if (this.strutEl === null) {
            const s = this.element.ownerDocument.createElement("div");
            s.dataset.declareStrut = "1";
            const st = s.style;
            st.position = "absolute";
            st.left = "0";
            st.top = "0";
            st.pointerEvents = "none";
            st.visibility = "hidden";
            this.element.appendChild(s);
            this.strutEl = s;
        }
        this.strutEl.style.height = `${h}px`;
        this.strutEl.style.width = `${Math.max(1, w)}px`;
    }
    /** Where this element lived before travelWith moved it (null = at home). */
    travelHomeEl = null;
    travelWith(host) {
        const el = this.element;
        if (host === null) {
            if (this.travelHomeEl !== null) {
                const home = this.travelHomeEl;
                if (el.parentElement !== home)
                    keepingFocus(el, () => home.appendChild(el));
                this.travelHomeEl = null;
                el.style.zIndex = "";
            }
            return;
        }
        const target = host.element;
        if (el.parentElement === target)
            return;
        if (this.travelHomeEl === null)
            this.travelHomeEl = el.parentElement;
        // absolute child of the host = the host's (content) coordinates, carried
        // by the platform's own scroll; z lifts it over the host's unindexed
        // children, so late-created rows never bury it — and the host isolates, so
        // the lift stays inside it: a guest paints above its host's own children
        // and never above the host's later siblings (planes.md §3.1, the hit
        // walk's order)
        keepingFocus(el, () => target.appendChild(el));
        target.style.isolation = "isolate";
        el.style.zIndex = "1";
    }
    isTraveling() { return this.travelHomeEl !== null; }
    /** The field this view holds, when it holds one (editable-dom.ts). */
    /** Where a view's own content goes, in paint order (its Image bitmap, its drawing, its text, then
     *  its children): the node after the bitmap — a drawing's place (the DOM renderer's). An <img>
     *  arrives late, on load, so it goes in at the front rather than after the children (weather's
     *  topBar, whose bitmap covered its zip Text). */
    contentAfterImage() {
        let n = this.element.firstChild;
        while (n !== null && (n === this.imgEl || n === this.tintEl || n === this.sliceEl))
            n = n.nextSibling;
        return n;
    }
    setImage(image) {
        this.imgEl?.remove();
        this.tintEl?.remove();
        this.tintEl = null;
        this.sliceEl?.remove();
        this.sliceEl = null;
        this.imgEl = image;
        if (image !== null) {
            // the bitmap is the view's content: what the picture IS — its name, or that it
            // is decoration — is said on the view's own element (semantics-dom.ts), so the
            // <img> itself is never read (no file name read aloud)
            if (image instanceof HTMLImageElement && !image.hasAttribute("alt"))
                image.alt = "";
            const s = image.style;
            s.position = "absolute";
            s.left = "0";
            s.top = "0";
            s.pointerEvents = "none"; // content is inert — hits are box-geometry
            this.applyStretch();
            this.element.insertBefore(image, this.element.firstChild);
            // (a slice layer goes just after the bitmap, which is only now in place)
            const layer = this.sliceEl; // (set by applyStretch just above)
            if (layer !== null && layer.parentNode === null)
                image.insertAdjacentElement("afterend", layer);
            this.applyTint();
        }
    }
    setImageStretch(stretch) {
        this.stretch = stretch;
        if (this.imgEl !== null) {
            this.applyStretch();
            this.applyTint();
        }
    }
    /** Nine-slice (nine-slice.ts): the bitmap drawn by a layer the size of the box wearing it as a
     *  CSS border-image, cut at the insets, corners kept and the rest stretched — the browser's own
     *  nine-slice, which also shrinks every part alike in a box too small for two corners. The <img>
     *  stays, unseen, as what the layer and a tint's mask name. */
    slice = null;
    sliceEl = null;
    setImageSlice(slices) {
        this.slice = slices;
        if (this.imgEl !== null) {
            this.applyStretch();
            this.applyTint();
        }
    }
    /** `url(src) t r b l fill / tpx rpx bpx lpx`: the cut, and the parts drawn at their own size. */
    sliceSpec(src) {
        const [t, r, b, l] = this.slice;
        return `url("${src}") ${t} ${r} ${b} ${l} fill / ${t}px ${r}px ${b}px ${l}px stretch`;
    }
    /** Tint (compositing.md §3.4): the bitmap becomes a MASK — its own pixels
     *  hide, and a color layer wearing `mask-image: url(src)` takes its exact
     *  geometry, so the result is the tint color shaped by the bitmap's alpha
     *  (template-image rendering). Bitmaps only — a <video> frame is not a
     *  CSS mask source, so a tinted video keeps its own pixels. */
    tintColor = null;
    tintEl = null;
    setImageTint(color) {
        this.tintColor = color;
        this.applyTint();
    }
    applyTint() {
        const img = this.imgEl;
        if (this.sliceEl !== null)
            this.sliceEl.style.visibility = this.tintColor === null ? "" : "hidden";
        if (this.tintColor === null || img === null || !(img instanceof HTMLImageElement)) {
            this.tintEl?.remove();
            this.tintEl = null;
            if (img !== null)
                img.style.visibility = this.sliceEl !== null ? "hidden" : "";
            return;
        }
        if (this.tintEl === null) {
            const t = img.ownerDocument.createElement("div");
            t.style.position = "absolute";
            t.style.pointerEvents = "none"; // content is inert — hits are box-geometry
            img.insertAdjacentElement("afterend", t); // exactly the bitmap's paint slot
            this.tintEl = t;
        }
        const t = this.tintEl.style;
        // same box the img occupies (applyStretch wrote these)
        t.left = img.style.left;
        t.top = img.style.top;
        t.width = img.style.width;
        t.height = img.style.height;
        t.background = colorToCss(this.tintColor);
        if (this.slice !== null) {
            const box = this.sliceSpec(img.src);
            t.webkitMaskBoxImage = box.replace(/ stretch$/, "");
            t.maskBorder = box;
            t.webkitMaskImage = "";
            t.maskImage = "";
            img.style.visibility = "hidden";
            return;
        }
        const fit = this.stretch === "cover" || this.stretch === "contain";
        // without object-fit an <img> stretches its content to its box, which is
        // mask-size 100% 100%; the aspect fits map to the mask's own cover/contain
        const size = fit ? this.stretch : "100% 100%";
        t.webkitMaskImage = `url("${img.src}")`;
        t.maskImage = `url("${img.src}")`;
        t.webkitMaskSize = size;
        t.maskSize = size;
        t.webkitMaskRepeat = "no-repeat";
        t.maskRepeat = "no-repeat";
        // the mask sits where the bitmap does: object-position's alignment
        const pos = fit ? `${FIT_POS[this.alignX] ?? "50%"} ${FIT_POS[this.alignY] ?? "50%"}` : "0 0";
        t.webkitMaskPosition = pos;
        t.maskPosition = pos;
        img.style.visibility = "hidden";
    }
    /** `100%` tracks the view box natively (a later resize costs no image
     *  bookkeeping); the un-stretched axis is pinned to the NATURAL dimension —
     *  CSS `auto` would preserve the intrinsic ratio and drag it along with the
     *  stretched axis, which is not what a single-axis stretch means (the
     *  canvas walk draws the un-stretched axis at natural size; found by
     *  weather's `fit=width` tab art). The element is always loaded
     *  when it crosses the seam, so the natural size is known. */
    applyStretch() {
        const img = this.imgEl;
        const s = img.style;
        if (this.slice !== null && img instanceof HTMLImageElement) {
            if (this.sliceEl === null) {
                const e = img.ownerDocument.createElement("div");
                e.style.position = "absolute";
                e.style.left = "0";
                e.style.top = "0";
                e.style.width = "100%";
                e.style.height = "100%";
                e.style.pointerEvents = "none"; // content is inert — hits are box-geometry
                img.insertAdjacentElement("afterend", e);
                this.sliceEl = e;
            }
            this.sliceEl.style.borderImage = this.sliceSpec(img.src);
            this.sliceEl.style.borderStyle = "solid";
            this.sliceEl.style.boxSizing = "border-box";
            this.sliceEl.style.visibility = this.tintColor === null ? "" : "hidden";
            s.objectFit = "";
            s.width = "100%";
            s.height = "100%";
            s.visibility = "hidden";
            return;
        }
        if (this.sliceEl !== null) {
            this.sliceEl.remove();
            this.sliceEl = null;
            s.visibility = "";
        }
        // an <img> reports naturalWidth, a <video> videoWidth — same fact, two
        // spellings, and the un-stretched axis is pinned to it either way
        const nat = naturalSize(img);
        // The aspect-preserving fits ride the platform: the element fills the box
        // and object-fit letterboxes (contain) or crops (cover) — the same math
        // the canvas walk does by hand.
        if (this.stretch === "cover" || this.stretch === "contain") {
            s.width = "100%";
            s.height = "100%";
            s.objectFit = this.stretch;
            s.objectPosition = `${FIT_POS[this.alignX] ?? "50%"} ${FIT_POS[this.alignY] ?? "50%"}`;
            return;
        }
        s.objectFit = "";
        s.width = this.stretch === "width" || this.stretch === "both" ? "100%" : `${nat.width}px`;
        s.height = this.stretch === "height" || this.stretch === "both" ? "100%" : `${nat.height}px`;
    }
    /** Its size as the renderer wrote it (the root realizes larger along a scroll axis, and its
     *  gesture default follows what the page can scroll). */
    noteSize(w, h) {
        if (w !== undefined)
            this.frameW = w;
        if (h !== undefined)
            this.frameH = h;
        if (this.isRoot) {
            this.applyRootSize();
            this.refreshTouchAction();
        }
    }
    /** Its touch-action must be written again (a claim replaced the pane's). */
    touchStale() { this.touchActionWritten = null; }
    /** The root's input router: its window listeners go with the program. */
    stopInput = null;
    destroy(within) {
        this.stopInput?.();
        this.stopInput = null;
        // a pane's scroll watch listens on the window for keys: it goes with the pane
        if (this.scrollWatch !== undefined) {
            this.scrollWatch.stop();
            PANE_WATCH.delete(this.element);
            this.scrollWatch = undefined;
        }
        this.richObserver?.disconnect();
        this.onRichResize = undefined;
        this.onRichSlots = undefined;
        CARVED.delete(this.element);
        CLIP_PATH.delete(this.element);
        if (TRANSFORMS.delete(this.element))
            TX.live--;
        // inside a subtree that goes with the top of this teardown, it leaves with
        // that element, in one removal, rather than one of its own
        const top = within;
        if (top === undefined || top === this || !top.element.contains(this.element))
            this.element.remove();
    }
}
/** The intrinsic size of whatever crossed the bitmap seam. An <img> spells it
 *  naturalWidth/Height; a <video> spells it videoWidth/Height. Before a
 *  video's metadata lands both are 0, which is honest — the box keeps its
 *  declared size until the real one is known. */
function naturalSize(el) {
    const v = el;
    if (typeof v.videoWidth === "number")
        return { width: v.videoWidth, height: v.videoHeight };
    const i = el;
    return { width: i.naturalWidth, height: i.naturalHeight };
}
/** Each scrolling pane's watcher, by its element — a scrollIntoView marks every
 *  scroller it will move. */
const PANE_WATCH = new WeakMap();
/** Bring `element` into view in whatever scrolls around it (a view's scrollIntoView; the engine's
 *  DOM renderer's too): `inset` lands it short of the top as scroll-margin, which the platform
 *  honors; the scrolls it causes are marked the program's on every scroller it moves (unmarked, a
 *  smooth one's events read as the user's); and the inline axis follows `align` only when a scroller
 *  above actually scrolls x — a `scrolls = y` pane is `overflow-x: hidden`, still a scroll container
 *  the platform would shift (the scroll model: a y-scroller's x is never the platform's to move). */
export function revealElement(element, align = "start", smooth = false, inset = 0) {
    // (set each time: an earlier reveal's inset is not this one's)
    element.style.scrollMarginTop = inset > 0 ? `${inset}px` : "";
    pageScrollWatch()?.program();
    for (let e = element.parentElement; e !== null; e = e.parentElement)
        PANE_WATCH.get(e)?.program();
    const inline = inlineAxisScrolls(element) ? align : "nearest";
    element.scrollIntoView({ block: align, inline, behavior: smooth ? "smooth" : "auto" });
}
/** Does any scroller above `element` scroll HORIZONTALLY? Inner panes carry Declare's own truth as
 *  their inline `overflow-x` (applyScrollStyle: `auto` iff `scrolls` includes x); the page root
 *  scrolls the document, whose width exceeds the viewport only when the App declared an x axis
 *  (applyRootSize sizes the clipped root to its extent on declared axes only). */
function inlineAxisScrolls(element) {
    for (let el = element.parentElement; el !== null; el = el.parentElement) {
        if (el.style.overflowX === "auto")
            return true;
        if (el.dataset.declareApp !== undefined) {
            const d = el.ownerDocument.scrollingElement ?? el.ownerDocument.documentElement;
            return d.scrollWidth > d.clientWidth;
        }
    }
    return false;
}
/** AN ELEMENT'S INPUT, every view's (bare.claim): its sink and wants, and the
 *  claims its handlers make of the platform — its touch-action (refreshTouchAction), the hold gate
 *  a drag needs from touchdown, the long-press defaults a drag view takes over, and the wheel
 *  stream an onWheel view takes. True when a pane's own touch-action was rewritten. */
/** The panes whose pull is told (setPull), by element: one listener a page notes a finger landing,
 *  and starts those it landed in. */
const PULLS = new WeakMap();
const PULL_PAGES = new WeakSet();
function followPulls(el, start) {
    PULLS.set(el, start);
    const doc = el.ownerDocument;
    if (PULL_PAGES.has(doc))
        return;
    PULL_PAGES.add(doc);
    doc.addEventListener("touchstart", (e) => { for (const at of e.composedPath())
        PULLS.get(at)?.(e); }, { capture: true, passive: true });
}
const GATE_L = new WeakMap();
const WHEEL_L = new WeakMap();
/** Safari's own pinch events on a desktop trackpad: a real start and end, a cumulative scale,
 *  rotation. Not while a finger is down: on a touch screen Safari fires them for two fingers too,
 *  which the touch path already has. */
const GESTURE_L = new WeakMap();
function syncGestureListeners(el, on) {
    const had = GESTURE_L.get(el);
    if (on && had === undefined) {
        const fire = (phase) => (ev) => {
            if (touchesDown > 0)
                return;
            const g = ev;
            const s = SINKS.get(el);
            if (s === undefined)
                return;
            ev.preventDefault();
            const appEl = el.closest("[data-declare-app]");
            const cx = g.clientX ?? lastPointerClient.x, cy = g.clientY ?? lastPointerClient.y;
            const r = appEl !== null ? localPoint(appEl, cx, cy) : localPoint(el, cx, cy);
            pinchFromGesture(el, s, phase, g.scale ?? 1, g.rotation ?? 0, r.x, r.y);
        };
        const l = { start: fire("start"), change: fire("change"), end: fire("end") };
        GESTURE_L.set(el, l);
        el.addEventListener("gesturestart", l.start);
        el.addEventListener("gesturechange", l.change);
        el.addEventListener("gestureend", l.end);
        watchTouches();
    }
    else if (!on && had !== undefined) {
        el.removeEventListener("gesturestart", had.start);
        el.removeEventListener("gesturechange", had.change);
        el.removeEventListener("gestureend", had.end);
        GESTURE_L.delete(el);
    }
}
function claimInput(el, sink, wants, refreshTouchAction) {
    let paneReplaced = false;
    if (sink !== null)
        SINKS.set(el, sink);
    else
        SINKS.delete(el);
    if (sink !== null && wants !== undefined)
        WANTS.set(el, wants);
    else
        WANTS.delete(el);
    // Declaring a handler CLAIMS from the browser exactly what that handler
    // needs to fire (refreshTouchAction realizes it as this element's
    // touch-action, covering the subtree by CSS's own chain rule).
    refreshTouchAction();
    // The wheel claim is not a touch-action: it is a non-passive listener that
    // takes the wheel stream — trackpad pinch included, which arrives as
    // ctrlKey wheels — before the browser scrolls the page or zooms it.
    // A drag's live half (docs/system-design/drag.md R3): from the moment a
    // drag holds the finger — at its start, or at a hold-gated owner's hold —
    // until release, every touchmove is refused, pinch and multi-finger pan
    // included, so no scroll can take a started drag back. Non-passive and in
    // place before touchstart (the browser decides there whether the sequence's
    // moves can be canceled); costs nothing to views that declare no drag.
    const gate = sink !== null && wants?.wantsDrag === true;
    const gl = GATE_L.get(el);
    if (gate && gl === undefined) {
        const l = (e) => { if (fingerHeldByDrag() && e.cancelable)
            e.preventDefault(); };
        GATE_L.set(el, l);
        el.addEventListener("touchmove", l, { passive: false });
    }
    else if (!gate && gl !== undefined) {
        el.removeEventListener("touchmove", gl);
        GATE_L.delete(el);
    }
    // a drag owner is marked, so a pane that is one, or sits inside one, pans
    // only on its own axes (paneTouchAction) and a pinch-zoomed page's relaxing
    // rule leaves the claim alone
    const wasDrag = el.dataset.declareDrag !== undefined;
    if (gate)
        el.dataset.declareDrag = "1";
    else
        delete el.dataset.declareDrag;
    if (gate !== wasDrag) {
        if (el.dataset.declareScroll !== undefined) {
            setTouchAction(el, paneTouchAction(el));
            paneReplaced = true;
        }
        el.querySelectorAll("[data-declare-scroll]").forEach((p) => { setTouchAction(p, paneTouchAction(p)); });
    }
    // A drag view owns the press's MEANING on itself — immediately, or at the
    // hold. The platform's long-press defaults over text (iOS selection + the
    // Copy/Translate callout) fire on the same stationary press and would win
    // the race (measured: a window title bar's hold-drag became a 570-char
    // selection, simulator 2026-07-29), so the claim suppresses them HERE —
    // per element, derived from the declared drag pair (claim-surface.md).
    // `user-select` inherits, so the claim covers the drag view's SUBTREE:
    // selectable content under a drag view is unselectable while the claim
    // stands — two claims on one finger, and the drag was declared. (The
    // measured race itself is doubly covered now: label runs carry leaf
    // `none` under the subtractive realization, so a title bar's text offers
    // the long-press nothing to bind to even before this element-level claim.)
    const dragOwns = sink !== null && wants?.wantsDrag === true;
    const st = el.style;
    if (dragOwns) {
        st.userSelect = "none";
        st.webkitUserSelect = "none";
        st.webkitTouchCallout = "none";
    }
    else if (st.webkitTouchCallout === "none") {
        st.userSelect = "";
        st.webkitUserSelect = "";
        st.webkitTouchCallout = "";
    }
    // a trackpad's pinch reaches a view that takes pinches as one (trackpad-pinch.ts)
    const wantsWheel = sink !== null && (wants?.wantsWheel === true || wants?.wantsTrackpadPinch === true);
    syncGestureListeners(el, sink !== null && wants?.wantsTrackpadPinch === true);
    const wl = WHEEL_L.get(el);
    if (wantsWheel && wl === undefined) {
        const l = (e) => {
            // Nearest claim wins, and delegation beats a claim: walk from the real
            // target up to this element — an intervening native scroller keeps its
            // wheel along an axis it scrolls (a `scrolls` pane inside a claiming
            // subtree still scrolls; one that scrolls only up and down lets a sideways
            // wheel go on to the claim, and the reverse), a nearer onWheel view has
            // already taken it, an editable or an island keeps its native interior.
            for (let t = e.target instanceof HTMLElement ? e.target : null; t !== null && t !== el; t = t.parentElement) {
                if (t.dataset.declareScroll !== undefined) {
                    const sx = t.style.overflowX === "auto", sy = t.style.overflowY === "auto";
                    if (e.ctrlKey || !passesWheel(sx && sy ? "both" : sx ? "x" : "y", e.deltaX, e.deltaY))
                        return;
                }
                if (t.dataset.declareSlot !== undefined)
                    return;
                if (t.tagName === "INPUT" || t.tagName === "TEXTAREA")
                    return;
                if (e.ctrlKey && WANTS.get(t)?.wantsTrackpadPinch === true)
                    return;
                if (WANTS.get(t)?.wantsWheel === true)
                    return;
            }
            const s = SINKS.get(el);
            if (s === undefined)
                return;
            const w = WANTS.get(el);
            // a pinch, to a view that takes it as a pinch: the same onPinch a touch screen's two fingers reach
            if (e.ctrlKey && w?.wantsTrackpadPinch === true) {
                const appEl = el.closest("[data-declare-app]");
                const r = appEl !== null ? localPoint(appEl, e.clientX, e.clientY) : localPoint(el, e.clientX, e.clientY);
                pinchFromWheel(el, s, r.x, r.y, e.deltaY);
                e.preventDefault();
                return;
            }
            if (w?.wantsWheel !== true)
                return;
            // `claim = x` (or `y`) claims that axis of the wheel, as it does of a
            // drag: a scroll along the other goes on to the page — a chart that pans
            // sideways leaves a vertical wheel scrolling past it. A pinch is the view's.
            if (!e.ctrlKey && passesWheel(WANTS.get(el)?.claimAxis, e.deltaX, e.deltaY))
                return;
            const p = localPoint(el, e.clientX, e.clientY);
            // The app root's point beside it, as the router gives every other
            // pointer event (input.ts rootPoint): the view's payload carries both.
            const appEl = el.closest("[data-declare-app]");
            const r = appEl !== null ? localPoint(appEl, e.clientX, e.clientY) : p;
            // View-local point, root point, the raw deltas, and `pinch`: a trackpad
            // pinch arrives on the wheel stream with the zoom-intent flag set (a
            // mouse user's ctrl+wheel zoom reports the same way) — one handler
            // hears wheels, trackpad scrolls, and trackpad pinches.
            s("wheel", p.x, p.y, { deltaX: e.deltaX, deltaY: e.deltaY, pinch: e.ctrlKey, rootX: r.x, rootY: r.y });
            e.preventDefault();
        };
        WHEEL_L.set(el, l);
        el.addEventListener("wheel", l, { passive: false });
    }
    else if (!wantsWheel && wl !== undefined) {
        el.removeEventListener("wheel", wl);
        WHEEL_L.delete(el);
    }
    return paneReplaced;
}
/** The touch-action a view's declared handlers claim (the language rule: the browser owns a gesture
 *  until a view claims it); "" for none. A root's default is its own (refreshTouchAction). */
function claimedTouchAction(w) {
    if (w?.wantsTouch === true)
        return "none";
    if (w?.wantsPinch === true && !(w?.wantsDrag === true && w?.wantsHold !== true))
        return "pan-x pan-y";
    if (w?.wantsDrag === true && w?.wantsHold !== true) {
        if (w.wantsPinch === true)
            return w.claimAxis === "x" ? "pan-y" : w.claimAxis === "y" ? "pan-x" : "none";
        return w.claimAxis === "x" ? "pan-y pinch-zoom" : w.claimAxis === "y" ? "pan-x pinch-zoom" : "pinch-zoom";
    }
    return "";
}
/** The page's viewport (its layout viewport: the root element's client box), read once and again
 *  only after the window resizes. Reading it forces a layout, and a layout forced in the middle of
 *  an update — between building a thousand views and placing them — leaves WebKit painting them
 *  slowly until they are laid out again (jfb's 10k rows: 2.7 s a frame in Safari): never read it
 *  where an update writes. */
const VIEWPORT = new WeakMap();
function viewportOf(doc) {
    let v = VIEWPORT.get(doc);
    if (v === undefined) {
        const de = doc.documentElement;
        v = { w: de.clientWidth, h: de.clientHeight };
        VIEWPORT.set(doc, v);
        doc.defaultView?.addEventListener("resize", () => { VIEWPORT.delete(doc); }, { once: true, passive: true });
    }
    return v;
}
/** What DomSurface's own setters do beyond their style write, for a view realized as a bare
 *  element, with no surface object (core/dom-renderer.ts). */
export const bare = {
    /** it moved: a box that moves every frame gets a layer (noteMoved) */
    moved: noteMoved,
    /** it is shown again: layers it covers give theirs up, and panes in it take their offsets */
    shown(el) { if (PROMOTED.size > 0)
        unpromoteCovered(); if (SCROLL_WANT_ANY)
        reassertScroll(el); },
    /** its input: asked for when the router first meets it (null: none) */
    input(el, resolve) {
        if (resolve === null) {
            LAZY.delete(el);
            SINKS.delete(el);
            WANTS.delete(el);
            pointerTarget(el);
            return;
        }
        LAZY.set(el, resolve);
        SINKS.set(el, UNASKED);
        pointerTarget(el);
    },
    /** its input given at once, with the claims its handlers make of the platform (a surface's
     *  touch-action is its own: the root's default, a pane's axes) */
    claim(el, sink, wants) {
        LAZY.delete(el);
        const s = DOM_SURFACE.get(el);
        const replaced = claimInput(el, sink, wants, () => { if (s !== undefined)
            s.refreshTouchAction();
        else if (el.dataset.declareScroll === undefined)
            setClaim(el, claimedTouchAction(WANTS.get(el))); });
        if (replaced && s !== undefined)
            s.touchStale();
        pointerTarget(el);
    },
    /** its input, now (it was a bare element's, and is a surface's) */
    resolve(el) {
        const f = LAZY.get(el);
        if (f === undefined)
            return null;
        LAZY.delete(el);
        return f(el);
    },
};
//# sourceMappingURL=dom-backend.js.map