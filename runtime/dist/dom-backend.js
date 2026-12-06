// DOM render backend — the first implementation of the render seam.
//
// Each view becomes an absolutely-positioned <div>, nested to mirror the view
// tree, so a child's x/y are relative to its parent: the LZX coordinate model
// expressed directly in CSS, with no layout engine involved (layout is R7).
//
// R3 content, all native where the DOM is native: text is a real DOM text
// run (the browser's rasterizer, selection, a11y), an image is a real <img>
// (stretch expressed as CSS %, so it tracks the view box for free), clip is
// CSS clip-path, and group opacity is what CSS opacity already means. Only a
// recorded *drawing* rasterizes — into this view's own <canvas>, sized by
// the recording's bounds (their first consumer). Content elements are
// created on first use: a plain colored view stays one bare <div>.
//
// R5 input rides the browser's own hit-testing: surfaces are pointer-inert
// until a sink arrives (setInput flips pointer-events on), content elements
// stay inert (hits are box-geometry, like the canvas walk), and resolution
// is target → nearest sinked surface; the pairing/click rule is shared
// (input.ts), so both backends decide clicks identically.
import { sharedClock } from "./animate.js";
import { setGraphicsSource } from "./metric-sources.js";
import { watchSelection } from "./edit-selection.js";
import { wireEditableInput, setEditableValue, applyEditableText, applyCaret } from "./editable-input.js";
import { allowedRef, notifyIslandSlot } from "./backend.js";
import { domTransform3D, unproject } from "./projective.js";
import { IDENTITY as IDENTITY_AFFINE, apply as applyAffine, cssMatrix, fromParts as affineFromParts, invert as invertAffine, isIdentity as affineIsIdentity, rotationOf as affineRotationOf, scaleOf as affineScaleOf } from "./affine.js";
import { colorToCss, insetCss, insetSides, isGradient, radiusIsSquare, strokeUniform, gradientCss } from "./value.js";
import { filterCss } from "./filter-css.js";
import { sideShadows } from "./stroke-sides.js";
import { applyDomMask, tintFilterRef } from "./dom-effects.js";
import { revealRichAnchor as revealAnchorIn, richBlocks, richInlineSlots, richMetrics, setRichClamp, setRichContent, setRichWidth } from "./dom-rich.js";
import {} from "./boxpaint.js";
import { effectiveFamily, fontMetrics, fontString, cssWeight, transformText } from "./measure.js";
import { renderClamped } from "./text-clamp.js";
import { profileHook } from "./reactive.js";
import { replay, rasterEntryCap, rasterPad, RASTER_MAX_DIM, RASTER_MAX_AREA } from "./draw.js";
import { onDprChange } from "./dpr.js";
import { routeInput, fingerHeldByDrag, passesWheel } from "./input.js";
import { dragScrolling } from "./drag-autoscroll.js";
import { lockFocusZoom } from "./viewport-lock.js";
import { observeVisibility, refreshObserved } from "./dom-visibility.js";
import { installDomSemantics } from "./semantics-dom.js";
import { applyPurpose } from "./purpose.js";
import { platformTimeout, clearPlatformTimeout } from "./platform-time.js";
/** A child is being moved (insertChild): a native blur it causes is not the
 *  person leaving the field. */
let MOVING_FOCUS = false;
/** True while an editable element is replaced in place (input ↔ textarea) and its
 *  focus carried across: neither the old element's blur nor the new one's focus is
 *  something the person did. */
let SWAPPING = false;
/** Move `el` (by `move`) without losing a focused field inside it. */
/** A drawing's raster area held to its view's box, for a view that clips: the
 *  part of `r` inside 0…w × 0…h, with a unit of margin so a mark ending on the
 *  edge keeps its antialiased pixel. Empty (zero-sized) when nothing is inside. */
function clipToBox(r, w, h) {
    const x = Math.max(r.x, -1), y = Math.max(r.y, -1);
    return { x, y, w: Math.max(0, Math.min(r.x + r.w, w + 1) - x), h: Math.max(0, Math.min(r.y + r.h, h + 1) - y) };
}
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
/** Style a native editable element to match the view's painted text metrics, so
 *  the caret and glyphs sit exactly where the static measure would place them. */
/** Field-wise equality over exactly what applyEditStyle writes — the spec
 *  object is rebuilt per push, so identity can never gate it. */
function editStyleEq(a, b) {
    return a.fontFamily === b.fontFamily && a.fontSize === b.fontSize &&
        a.fontWeight === b.fontWeight && a.letterSpacing === b.letterSpacing &&
        a.color === b.color && a.align === b.align && a.italic === b.italic;
}
function applyEditStyle(el, st) {
    const s = el.style;
    // The EFFECTIVE family, not the authored one: OpenType figures ride the
    // family name (font-features.ts), and this element must paint in the family
    // the shared measurer measured, or its width is a lie.
    s.fontFamily = effectiveFamily(st);
    s.fontSize = st.fontSize + "px";
    s.fontWeight = cssWeight(st.fontWeight);
    s.letterSpacing = st.letterSpacing === 0 ? "normal" : st.letterSpacing + "px";
    s.color = colorToCss(st.color);
    s.textAlign = st.align ?? "left";
    s.fontStyle = st.italic === true ? "italic" : "normal";
    const m = fontMetrics(fontString(st));
    s.lineHeight = m.ascent + m.descent + "px";
}
/** Perceived lightness of a solid color, 0 (black) → 1 (white) — sRGB relative
 *  luminance, the same weights the contrast math everywhere uses. */
function luminanceOf(c) {
    const ch = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * ch((c >> 16) & 0xFF) + 0.7152 * ch((c >> 8) & 0xFF) + 0.0722 * ch(c & 0xFF);
}
/** Tell the platform which scheme the editable's own box is, so the chrome only
 *  the BROWSER draws follows it: the scrollbar inside a multiline field, the
 *  selection highlight, the placeholder, autofill. Declare styles the text, but
 *  none of those are ours to paint — left unset they render light-on-light
 *  inside a dark field. Read from the field's resolved fill rather than any
 *  app-level dark flag: the box's own background is the thing they sit on, and
 *  it is a fact the surface already has. A gradient or an unfilled field keeps
 *  the platform default. */
const EDIT_SCHEME_FILL = new WeakMap();
function applyEditScheme(el, fill) {
    if (EDIT_SCHEME_FILL.get(el) === fill)
        return;
    EDIT_SCHEME_FILL.set(el, fill);
    if (fill === null || typeof fill !== "number") {
        el.style.colorScheme = "";
        return;
    }
    el.style.colorScheme = luminanceOf(fill) < 0.4 ? "dark" : "light";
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
 *  sweeps the app, and insertChild resolves what waited once its tree arrives. */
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
            anchorEnds(el);
            sendHome(el); // this regime is not a pane's — never leave it in a frame
            return;
        }
    }
}
/** Write a style property only when it differs from what the same writer last
 *  wrote there (`written`). Each CSSOM write is parsed, and a push that changes
 *  one input rewrites every property it owns; this keeps the unchanged ones off
 *  the DOM. Safe only where that writer is the property's one writer. */
function put(s, written, prop, v) {
    if (written[prop] !== v) {
        written[prop] = v;
        s[prop] = v;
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
function anchorEnds(el) {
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
    const surface = DOM_SURFACE.get(el);
    const h = surface !== undefined && surface.heightGiven ? String(surface.frameH) : undefined;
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
 *  declared order: chrome declared before the content paints under it, chrome
 *  declared after paints over it (restackFrames). */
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
            const z = contentAfter ? "" : "2";
            if (k.style.zIndex !== z)
                k.style.zIndex = z;
        }
        else if (DOM_SURFACE.has(k) && k.style.zIndex === "")
            contentAfter = true; // a view's element, not a guest or the strut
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
const CARVED = new Map();
/** Each view's element → its surface, so a change of `pointerEvents` can reach
 *  the surfaces below it (a `"none"` switches off its whole subtree). */
const DOM_SURFACE = new WeakMap();
/** Re-derive the effective pointer-events of every surface at and below `el`. */
function refreshPointerBelow(el) {
    DOM_SURFACE.get(el)?.refreshPointer();
    const all = el.getElementsByTagName("*");
    for (let i = 0; i < all.length; i++)
        DOM_SURFACE.get(all[i])?.refreshPointer();
}
// ── Transform-aware localization ─────────────────────────────────────────────
// The browser's own hit-test follows CSS transforms, so a rotated or scaled
// view TARGETS correctly — but localizing the point by rect subtraction does
// not: getBoundingClientRect() on a transformed element is the AABB of the
// transformed box, and `clientX - rect.left` measures inside the wrong frame.
// TRANSFORMS holds every live declare transform (applyTransform maintains it,
// destroy retires it); localPoint pulls a client point down through the layout
// chain instead — offsetLeft/scrollLeft are UNtransformed layout facts, so
// each transformed hop inverts about its own origin, exactly the walk the
// canvas backend's invertTransform does model-side. An embedded child app's
// router rides the same path through its rootEl, which is how an island inside
// a rotated host window hears honest coordinates. Zero live transforms —
// almost every app, almost all the time — is the untouched fast path.
const TRANSFORMS = new WeakMap();
// The DOM backend's raster LEDGER: every per-view drawing canvas is retained-
// mode bytes (the canvas IS the content), so there is nothing to evict — but
// what is held should be visible, and a density request the cap refused should
// be countable rather than silent. The same diag family as the canvas memo's.
let domRasterBytes = 0;
let domRasterClamped = 0;
let domDrawings = 0; // surfaces holding a drawing's backing store now
// what this renderer's drawings hold (RuntimeMetrics' graphics): bytes are the
// backing stores' sizes; promoted layers are the views moving on a layer of their
// own. Registered when a DomBackend is made, so the renderer in use answers.
const domGraphics = () => ({ renderer: "dom", drawings: { count: domDrawings, bytes: domRasterBytes }, layers: PROMOTED.size, rasterCache: null });
globalThis.__declareDomRasterStats =
    () => ({ bytes: domRasterBytes, clamped: domRasterClamped });
let liveTransforms = 0;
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
                el.scrollTop = t;
        }
        if (w.x !== undefined) {
            const t = wantX(el, w.x);
            if (Math.abs(el.scrollLeft - t) > 0.5)
                el.scrollLeft = t;
        }
    };
    put(root);
    root.querySelectorAll("[data-declare-scroll]").forEach(put);
}
/** Is any live declare transform on el's ancestor chain (self included)? */
function declareTransformed(el) {
    if (liveTransforms === 0)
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
function throughTransforms(el, cx, cy) {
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
        // on its App, whose box-clip is true CONTAINMENT (setBoxClip below).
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
            for (const [cel, surf] of CARVED) {
                if (cel === el || !rootEl.contains(cel))
                    continue;
                const owner = cel.closest("[data-declare-app]");
                if (owner !== rootEl && owner !== null)
                    continue; // an embedded app's — its own router resolves it
                if (!surf.carvedHit(e.clientX, e.clientY))
                    continue;
                if (el === null || paintedAbove(cel, el))
                    el = cel;
            }
            if (el === null)
                return null;
            let pinch, hold, context, move;
            let drag;
            // the scroll axes (with range) from the pressed view up to its drag owner
            const kept = { x: false, y: false };
            for (let pe = el; pe !== null; pe = pe === rootEl ? null : pe.parentElement) {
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
                if (pinch !== undefined && hold !== undefined && context !== undefined && drag !== undefined && move !== undefined)
                    break;
            }
            const p = localPoint(el, e.clientX, e.clientY);
            return { key: el, sink: SINKS.get(el), ...WANTS.get(el), pinch, hold, context, drag, move, kept, x: p.x, y: p.y };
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
 *  from BOTH sides of the arrival race — the parent's setBoxClip/insertChild
 *  and a child's late-flushed setIgnoreClip. Idempotent. */
function ensureClipBoxFor(el) {
    const existing = el.querySelector(":scope > [data-declare-clipbox]");
    if (existing !== null)
        return existing;
    const box = el.ownerDocument.createElement("div");
    box.style.position = "absolute";
    box.style.inset = "0";
    box.style.borderRadius = "inherit";
    box.dataset.declareClipbox = "1";
    box.style.overflow = el.style.overflow || "clip";
    el.style.overflow = "";
    const kids = Array.from(el.children);
    let anchor = null;
    for (const k of kids) {
        if (k.dataset.declareIgnoreclip === "1")
            continue;
        if (anchor === null) {
            el.insertBefore(box, k);
            anchor = k;
        }
        box.appendChild(k);
    }
    if (anchor === null)
        el.appendChild(box);
    return box;
}
/** Each drawing's canvas → the surface that rasters it: an `imageRendering` change on an
 *  ancestor re-rasters the drawings inside (setScaling). */
const DRAWING_OF = new WeakMap();
/** The roles a row count and a row index belong on. */
const GRIDDY = new Set(["grid", "treegrid", "table", "row"]);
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
export class DomSurface {
    element;
    textEl = null;
    editEl = null;
    edit = null;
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
    drawEl = null;
    drawing = null;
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
    /** The box's retained paint state — cornerRadius/stroke/shadow that decorate()
     *  brushes onto the div as CSS. `fillV` keeps the raw Fill for the gradient
     *  string. (The box is the div itself, painting beneath its children — no
     *  per-view canvas.) */
    box = {
        width: 0, height: 0, fill: null, gradient: null, cornerRadius: 0, stroke: null, shadow: null,
    };
    fillV = null;
    /** `visible` as this surface last set it. A hidden view's drawing is not
     *  rasterized — see setDrawing — and the raster it would have made is OWED
     *  until it shows. */
    shown = true;
    drawOwed = false;
    /** The composed scale (ancestor scales, NOT dpr) the drawing was last told
     *  it is seen at — from setRasterScale, at rest. 1 until the feed speaks. */
    composedScale = 1;
    /** Device px per view unit of the raster currently in the canvas; 0 = none. */
    rasterK = 0;
    rasterBytes = 0;
    /** The view whose drawing this is (setDrawing), named by the profiler. */
    owner = undefined;
    /** Set once the drawing raster has ever existed (arms the dpr watch once). */
    unwatchDpr = null;
    gone = false;
    constructor() {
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
    // Position rides the TRANSFORM whenever this box is already transformed, and
    // `left`/`top` otherwise. Mixing them is the bug: `left`/`top` are layout
    // properties the compositor cannot animate, so a box whose scale changes on
    // the transform while its position changes in layout has the two halves of
    // one pose travelling different pipelines with no guarantee they land in the
    // same presented frame. Untransformed boxes keep the plain layout path.
    posX = 0;
    posY = 0;
    setX(v) { if (v !== this.posX)
        noteMoved(this.element); this.posX = v; this.placeAxis("left", v); }
    setY(v) { if (v !== this.posY)
        noteMoved(this.element); this.posY = v; this.placeAxis("top", v); }
    /** One axis's move writes that axis alone; a transformed box places itself whole. */
    placeAxis(edge, v) {
        if (!affineIsIdentity(this.xform) || this.spec3D !== null)
            this.applyTransform(this.pivotXCache, this.pivotYCache);
        else {
            this.element.style[edge] = v + "px";
            anchorEnds(this.element);
        }
    }
    placeSelf() {
        if (!affineIsIdentity(this.xform) || this.spec3D !== null)
            this.applyTransform(this.pivotXCache, this.pivotYCache);
        else {
            this.element.style.left = this.posX + "px";
            this.element.style.top = this.posY + "px";
            anchorEnds(this.element);
        }
    }
    setEndAnchor(axis, on) {
        if (axis === "y") {
            if (on)
                this.element.dataset.declareEndY = "";
            else
                delete this.element.dataset.declareEndY;
        }
        else {
            if (on)
                this.element.dataset.declareEndX = "";
            else
                delete this.element.dataset.declareEndX;
        }
        this.placeSelf();
    }
    setWidth(v) {
        const was = this.frameW;
        this.frameW = v;
        if (this.clampRule !== null && v !== was)
            this.renderClamped(); // the lines were cut at the old width
        this.element.style.width = v + "px";
        this.box.width = v; // border-radius/background track the box via CSS — no re-raster
        if (this.isRoot) {
            this.applyRootSize();
            this.refreshTouchAction();
        }
        if (this.boxClipped && v !== was)
            this.rerasterClipped();
    }
    setHeight(v) {
        const was = this.frameH;
        this.frameH = v;
        this.element.style.height = v + "px";
        this.heightGiven = true;
        anchorEnds(this.element);
        this.box.height = v;
        if (this.isRoot) {
            this.applyRootSize();
            this.refreshTouchAction();
        }
        if (this.boxClipped && v !== was)
            this.rerasterClipped();
    }
    /** The view-model frame (setWidth/setHeight, verbatim) — the ROOT element
     *  may realize LARGER than it along a declared scroll axis (applyRootSize). */
    /** package-private: a mask stencil's bitmap reads its box (dom-effects.ts) */
    frameW = 0;
    frameH = 0;
    /** whether a height was ever written: what anchorEnds grows by the band */
    heightGiven = false;
    /** the box decoration values decorate() last wrote (put): it is their one writer */
    boxWritten = null;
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
    /** A scrolling pane's browser-drawn scrollbar follows the pane's own fill
     *  (the editable-scheme rule, applied to scrollers). */
    applyScrollScheme() {
        const f = this.fillV;
        this.element.style.colorScheme = typeof f === "number" ? (luminanceOf(f) < 0.4 ? "dark" : "light") : "";
    }
    setFill(f) {
        this.fillV = f;
        // an editable already mounted here re-reads the scheme: a themed field's
        // fill arrives (and flips light↔dark) after the element exists
        if (this.editEl !== null)
            applyEditScheme(this.editEl, f);
        // a scroller's scrollbar likewise: the theme's bg lands after attach
        if (this.scrollYOn || this.scrollXOn)
            this.applyScrollScheme();
        if (isGradient(f)) {
            this.box.gradient = f;
            this.box.fill = null;
        }
        else {
            this.box.gradient = null;
            this.box.fill = f === null ? null : colorToCss(f);
        }
        this.decorate();
        // The page-behind-the-app paint (attachRoot) follows a LIVE fill: a
        // top-level app whose fill is a constraint (the weather app's sky tone)
        // re-tints Safari's own bands — the status area, the collapsed toolbar —
        // which take their color from the page background. `theme-color` rides
        // along: it is Apple's DESIGNED channel for the browser-chrome color, and
        // where the background is only sampled-with-a-wash, the meta is honored
        // as the chrome's own tone (and tracked live). Top-level roots only; an
        // embedded island must not touch the shared page.
        if (this.isRoot && this.box.fill !== null) {
            const doc = this.element.ownerDocument;
            if (doc.body !== null && this.element.closest("[data-declare-embed]") === null) {
                doc.documentElement.style.background = this.box.fill;
                doc.body.style.background = this.box.fill;
                let tc = doc.querySelector('meta[name="theme-color"]');
                if (tc === null) {
                    tc = doc.createElement("meta");
                    tc.name = "theme-color";
                    doc.head.appendChild(tc);
                }
                tc.content = this.box.fill;
            }
        }
    }
    setCornerRadius(r) {
        // Rounds the painted box only — children are never clipped, matching
        // the recorded lean and the walk.
        this.box.cornerRadius = r;
        this.decorate();
    }
    setStroke(st) {
        this.box.stroke = st;
        this.decorate();
    }
    setShadow(sh) {
        this.box.shadow = sh;
        this.decorate();
    }
    /** Box decoration — pure CSS, ALWAYS (fill/gradient = background, cornerRadius
     *  = border-radius, shadow + inset ring = box-shadow). A rounded box is a
     *  plain composited div, NOT a per-view canvas raster: resizing it each frame
     *  then costs one cheap relayout instead of a GPU re-rasterization + command-
     *  buffer flush per box per frame (the jank that capped the zoom's frame rate).
     *  The old raster pinned corner AA to the Canvas backend's path AA pixel-for-
     *  pixel; border-radius corner AA differs by a few pixels per corner — absorbed
     *  by the suite's AA-tolerant compare (same class of difference as DOM text vs
     *  fillText), invisible to the eye, and the price of a 120fps zoom. One CSS
     *  property carries the drop shadow AND the inside border (an inset zero-blur
     *  ring — a CSS `border` would shift absolutely-positioned children). */
    decorate() {
        const s = this.element.style;
        // each of the three is written only when it changed: a fill animating alone
        // leaves the corners and the shadow list untouched (the background shorthand
        // alone resets eight longhands)
        const w = (this.boxWritten ??= Object.create(null));
        const f = this.fillV;
        put(s, w, "background", f === null ? "" : isGradient(f) ? gradientCss(f) : colorToCss(f));
        // one value, or four (CSS's own order — top-left clockwise — is Radius's)
        const cr = this.box.cornerRadius;
        put(s, w, "borderRadius", radiusIsSquare(cr) ? "" : typeof cr === "number" ? cr + "px" : cr.map((v) => Math.max(0, v) + "px").join(" "));
        const parts = [];
        const sh = this.box.shadow;
        if (sh !== null)
            parts.push(`${sh.dx}px ${sh.dy}px ${sh.blur}px ${colorToCss(sh.color)}`);
        // The border: one inset ring when every side is the same, and one inset
        // shadow PER SIDE when they are not (stroke-sides.ts `sideShadows`, which
        // owns everything the four-element form means).
        const uni = strokeUniform(this.box.stroke);
        if (uni === undefined) {
            for (const band of sideShadows(this.box.stroke))
                parts.push(band);
        }
        else if (uni !== null) {
            parts.push(`inset 0 0 0 ${uni.width}px ${colorToCss(uni.color)}`);
        }
        put(s, w, "boxShadow", parts.join(", "));
    }
    /** Arm the shared dpr watch once (the drawing raster must stay crisp across
     *  zoom / display moves; box decoration is CSS and text/<img> re-render
     *  natively, so neither needs it). */
    watchDpr() {
        if (this.unwatchDpr !== null)
            return;
        this.unwatchDpr = onDprChange(() => !this.gone, () => { if (this.drawEl !== null) {
            if (this.shown)
                this.rasterize();
            else
                this.drawOwed = true;
        } });
    }
    setVisible(v) {
        this.element.style.display = v ? "" : "none";
        if (v && PROMOTED.size > 0)
            unpromoteCovered();
        // THE HIDDEN-RASTER SKIP. A hidden view's drawing is never seen, and its
        // per-view canvas is the largest thing this backend allocates — weather's
        // WSky comment records designing AROUND this ("a hidden draw() still
        // allocates its canvas at full size … tens of megabytes of backing store
        // nobody can see"). The canvas backend never paints a hidden surface and
        // the Mac host skips it (LayerTree skippedRasterN); this was the one
        // renderer that paid. Hiding RELEASES the backing store — a zero-sized
        // canvas holds no pixels — and showing pays the raster back. The honest
        // price of the skip is that re-raster on show; the Mac host counts both
        // sides (skipped vs revealed), and the trade is the same one.
        this.shown = v;
        if (!v) {
            if (this.drawEl !== null && this.drawing !== null) {
                this.drawEl.width = 0;
                this.drawEl.height = 0;
                this.setRasterBytes(0);
                this.rasterK = 0;
                this.drawOwed = true;
            }
        }
        else if (this.drawOwed) {
            this.drawOwed = false;
            if (this.drawing !== null && this.drawing.bounds !== null)
                this.rasterize();
        }
        // A HIDDEN native scroller is not a scroller: `display: none` makes the
        // browser report `scrollTop` as 0 while it privately keeps the offset,
        // and refuse writes. So a program that scrolls a hidden pane home — the
        // ordinary "this panel opens at the top" — got BOTH halves wrong: the
        // write was swallowed (the guard in scrollToY saw a 0 that wasn't real),
        // and the browser then restored its own stale offset on show, leaving the
        // model reading 0 over content scrolled somewhere else. Measured on iOS
        // 18.2 and Chrome, 2026-08-09. The model is the authority, so re-assert
        // it here, when the element can finally take it.
        if (v && SCROLL_WANT_ANY)
            reassertScroll(this.element);
    }
    /** A view's cursor shows while the pointer is over it, even with no handler
     *  of its own (a resize edge over a window frame): such a view is
     *  hit-testable for the cursor's sake, and its presses pass to the view
     *  beneath (the router, above). */
    setCursor(c) {
        this.element.style.cursor = c;
        this.updateCarved();
    }
    setDirection(d) {
        if (d === "ltr" || d === "rtl" || d === "auto")
            this.element.dir = d;
        else
            this.element.removeAttribute("dir");
    }
    peOverride = "";
    setPointerEvents(m) {
        this.peOverride = m;
        // the authored value marks the element, so the views below read it: a
        // `"none"` switches the subtree off; an `"auto"` below it switches back on
        if (m === "")
            delete this.element.dataset.declarePe;
        else
            this.element.dataset.declarePe = m;
        refreshPointerBelow(this.element);
    }
    /** Re-derive the effective pointer-events (an ancestor's `pointerEvents`
     *  may have changed). */
    refreshPointer() { this.updateCarved(); }
    /** Switched off for the pointer: its own `"none"`, or the nearest authored
     *  value above it is `"none"`. */
    pointerOff() {
        if (this.peOverride !== "")
            return this.peOverride === "none";
        return this.element.parentElement?.closest("[data-declare-pe]")?.getAttribute("data-declare-pe") === "none";
    }
    setOpacity(o) {
        // OPACITY IS PAINT, NOT PRESENCE (ruled): a fully transparent view is still
        // hittable, subtree included. This used to force `visibility: hidden` at
        // opacity 0 to prune input — which is what CSS opacity does NOT do, so the
        // DOM arm disagreed with its own hit-testing, with the canvas walk, and with
        // the `hovered`/`pressed` intrinsics (which consider only `visible`). The
        // gates that mean "not there" are `visible` and `pointerEvents`; an author who
        // wants a fade to become absence writes `visible = { opacity > 0 }`.
        const s = this.element.style;
        // An opacity that CHANGES (a fade, a sheet's scrim) gets its own layer:
        // Safari repaints a changed opacity only within the box of whatever moved
        // with it, so a scrim hung outside its sliding sheet's box dimmed a strip
        // beside the sheet and left the rest (2026-10-17, Cadence 14). A static
        // opacity is written once and stays unlayered.
        if (s.opacity !== "" && s.opacity !== String(o) && s.willChange === "")
            s.willChange = "opacity";
        s.opacity = String(o);
        // unseen is unread: a screen reader passes over what has faded out
        this.setFaded?.(o === 0);
    }
    // Scale + rotation compose into ONE CSS transform about one origin — the
    // runtime pushes both calls together (view.ts pushTransform), so the pair
    // here is never half-updated.
    scaleK = 1;
    rotationDeg = 0;
    /** The whole paint transform about the pivot (affine.ts); the similarity
     *  setters rebuild it, setTransform hands it over whole. */
    xform = IDENTITY_AFFINE;
    setTransform(m, px, py) {
        this.xform = m;
        this.scaleK = affineScaleOf(m);
        this.rotationDeg = (affineRotationOf(m) * 180) / Math.PI;
        this.applyTransform(px, py);
    }
    /** The third dimension (graphics-pass.md §6): CSS rotateX/rotateY/translateZ
     *  about the pivot, seen through the parent's `perspective`; the registry
     *  keeps the homography for the pointer inverse. */
    spec3D = null;
    setTransform3D(spec) {
        this.spec3D = spec;
        this.element.style.backfaceVisibility = spec !== null && spec.backfaceHidden ? "hidden" : "";
        this.applyTransform(this.pivotXCache, this.pivotYCache);
    }
    setPerspective(px) {
        const s = this.element.style;
        s.perspective = px > 0 ? `${px}px` : "";
        s.perspectiveOrigin = px > 0 ? "50% 50%" : "";
    }
    pivotXCache = 0;
    pivotYCache = 0;
    setScale(scale, pivotX, pivotY) {
        this.scaleK = scale;
        this.xform = affineFromParts({ scale, scaleX: 1, scaleY: 1, rotation: this.rotationDeg, skewX: 0, skewY: 0, pivotX, pivotY });
        this.applyTransform(pivotX, pivotY);
    }
    setRotation(deg, pivotX, pivotY) {
        this.rotationDeg = deg;
        this.xform = affineFromParts({ scale: this.scaleK, scaleX: 1, scaleY: 1, rotation: deg, skewX: 0, skewY: 0, pivotX, pivotY });
        this.applyTransform(pivotX, pivotY);
    }
    applyTransform(pivotX, pivotY) {
        // A CSS transform is paint-only (never reflows siblings) and the browser
        // accounts for it in hit-testing, so a transformed interactive box stays
        // correctly clickable. Identity clears the property so an untouched view
        // pays nothing. Scale-then-rotate about the shared pivot (the documented
        // order — commutative for uniform scale, so the CSS right-to-left
        // application changes nothing).
        this.pivotXCache = pivotX;
        this.pivotYCache = pivotY;
        if (affineIsIdentity(this.xform) && this.spec3D === null) {
            this.element.style.transform = "";
            this.element.style.transformOrigin = "";
            this.element.style.left = this.posX + "px"; // hand position back to layout
            this.element.style.top = this.posY + "px";
            if (TRANSFORMS.delete(this.element))
                liveTransforms--;
            return;
        }
        this.element.style.left = "0px";
        this.element.style.top = "0px";
        if (!TRANSFORMS.has(this.element))
            liveTransforms++;
        const t3 = this.spec3D === null ? null : domTransform3D(this.xform, this.posX, this.posY, pivotX, pivotY, this.spec3D);
        TRANSFORMS.set(this.element, { m: this.xform, tx: this.posX, ty: this.posY, h: t3?.h });
        // the pivot is folded into the matrix, so the CSS origin is the corner
        this.element.style.transformOrigin = "0 0";
        this.element.style.transform = "translate(" + this.posX + "px," + this.posY + "px) " + (t3?.css ?? "") + cssMatrix(this.xform);
    }
    /** `imageRendering` (backend.ts). CSS's `image-rendering` is INHERITED, so one
     *  declaration here reaches every <img>, tint mask and drawing canvas in the
     *  subtree — the platform's own cascade, as a transform's is. A drawing's
     *  density is this backend's to choose, so the subtree's drawings re-raster:
     *  under `pixelated` at one pixel per view unit (rasterize), enlarged whole
     *  by the transforms above. The mark is what a drawing looks up. */
    setScaling(mode) {
        const pixelated = mode === "pixelated";
        this.element.style.imageRendering = pixelated ? "pixelated" : "";
        if (pixelated)
            this.element.dataset.declareScaling = "pixelated";
        else
            delete this.element.dataset.declareScaling;
        this.element.querySelectorAll("canvas").forEach((c) => {
            const s = DRAWING_OF.get(c);
            if (s !== undefined && s.drawing !== null && s.drawing.bounds !== null) {
                if (s.shown)
                    s.rasterize();
                else
                    s.drawOwed = true;
            }
        });
    }
    /** Under a `pixelated` view (this one or an ancestor): the drawing is held at
     *  one pixel per unit. */
    pixelated() { return this.element.closest("[data-declare-scaling]") !== null; }
    setBlend(mode) {
        // The schema's camelCase token → CSS's hyphenated spelling (colorDodge →
        // color-dodge). mix-blend-mode is the whole §4.1 ruling natively: the
        // element blends as a unit (children included) against the backdrop
        // within its nearest stacking-context-isolating ancestor — and the
        // boundaries CSS would NOT create on its own (the app root, a scroller)
        // get explicit `isolation: isolate` (attachRoot, applyScrollStyle).
        this.element.style.mixBlendMode = mode === "normal" ? "" : mode.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        if (mode !== "normal")
            unpromoteAbove(this.element);
    }
    setBackdrop(spec) {
        // Compositor-native, effectively free. The element's own border-radius /
        // clip-path already bounds the sampled region (the view's painted shape),
        // and CSS over-scans the sample internally. `backdrop-filter` also
        // isolates in CSS — which matches the §4.1 list, since a frosted view is
        // an offscreen group on canvas too. The -webkit- twin carries Safari.
        // The list is the one filter vocabulary (graphics-pass.md §1); `tint`
        // rides as an SVG colour-matrix reference the document registers once.
        const v = spec === null ? "" : filterCss(spec, 1, (c) => tintFilterRef(this.element.ownerDocument, c));
        const s = this.element.style;
        s.backdropFilter = v;
        s.webkitBackdropFilter = v;
    }
    /** The view's own painted subtree, filtered as a group (graphics-pass.md
     *  §1): CSS `filter` on the element. Children are DOM descendants, so the
     *  group is the element's rendering — and CSS `filter` creates a stacking
     *  context and a backdrop root, exactly the isolation §4.1 rules. Lengths
     *  are CSS px, which scale with the element's transform as view units do. */
    setFilter(list) {
        this.element.style.filter = list === null ? "" : filterCss(list, 1, (c) => tintFilterRef(this.element.ownerDocument, c));
    }
    /** The soft mask (graphics-pass.md §2): CSS `mask-image`, realized in
     *  dom-effects.ts. package-private: the realization reads these. */
    maskSpec = null;
    /** Surfaces masked by THIS one's raster (a draw() stencil re-exports on re-raster). */
    maskUsers = null;
    /** A stencil asked twice with nothing to give is not still loading — warn then. */
    stencilSettled = false;
    setMask(spec) {
        this.maskSpec = spec;
        this.applyMask();
    }
    /** a mask was painted once: clearing it later still reaches the mask module */
    maskPainted = false;
    applyMask() {
        if (this.maskSpec === null && !this.maskPainted)
            return; // never masked: the mask module is not asked
        this.maskPainted = true;
        applyDomMask(this);
    }
    setClip(d) {
        // clip-path clips native hit-testing along with the pixels, so the
        // clipped-away part of an interactive box falls through — the same
        // subtraction the canvas walk's isPointInPath makes. (For a clipped SINK
        // that promise needs help: see CARVED above and updateCarved below.)
        this.element.style.clipPath = d === null ? "" : `path("${d}")`;
        this.clipData = d;
        this.clipObj = null;
        this.updateCarved();
    }
    /** The path clip's path data / lazily-built Path2D (carved-hit testing). */
    clipData = null;
    clipObj = null;
    /** Selection phase 2 (RULED 2026-08-06, David — "the normal web page
     *  thing" inside selectable regions): a container the author declared
     *  `selectable = true` becomes a SELECTION SURFACE — pointer-hittable and
     *  explicitly `text`, stamped, region-flipped — so a press on the gaps
     *  BETWEEN its blocks anchors a native selection exactly as it would on a
     *  page. Leaves keep winning where they exist (deepest hittable element);
     *  this only catches what used to fall through to the inert body. */
    selectableRegion = false;
    setSelectableRegion(on) {
        const el = this.element;
        this.selectableRegion = on;
        const st = el.style;
        if (on) {
            st.userSelect = "text";
            st.webkitUserSelect = "text";
            el.dataset.declareSelectable = "1";
            refreshSelectableRegion(el);
        }
        else {
            st.userSelect = "";
            st.webkitUserSelect = "";
            delete el.dataset.declareSelectable;
        }
        this.updateCarved();
    }
    /** Reconcile carved-sink state (see CARVED): membership, and the element's
     *  effective pointer-events — switched off (its own or an ancestor's
     *  `"none"`) > carved-inert > sink default (a declared selection surface
     *  counts as a pointer target). */
    updateCarved() {
        const el = this.element;
        // `"none"` here or above switches it off; otherwise (`"auto"` switches a
        // part of an off subtree back on, as normal) it takes the pointer when it
        // has something to do with it
        const off = this.pointerOff();
        // a carved sink switched off is no target for the router's own probe either: it
        // took the press from the Control beneath it (Presentify run 14: a deck card's
        // click, over a picture's clipped shapes that declared handlers, never fired)
        if (this.clipData !== null && SINKS.has(el) && !off)
            CARVED.set(el, this);
        else
            CARVED.delete(el);
        el.style.pointerEvents =
            off ? "none"
                : CARVED.has(el) ? "none"
                    : SINKS.has(el) || this.selectableRegion || el.style.cursor !== "" ? "auto" : "none";
        // An editable's native element is the press target itself: a `"none"` on it
        // or above it reaches it too, or the field still takes the press.
        if (this.editEl !== null)
            this.editEl.style.pointerEvents = off ? "none" : "auto";
    }
    /** Does the viewport point fall in this carved sink's clipped region?
     *  Local coords unwind a uniform scale (rect vs layout box ratio), then the
     *  Path2D answers with the canvas walk's default nonzero rule. */
    carvedHit(cx, cy) {
        const el = this.element;
        if (!el.isConnected)
            return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || cx < r.left || cx >= r.right || cy < r.top || cy >= r.bottom)
            return false;
        // (No visibility test: `visible = false` is `display: none`, which already
        // fails the rect check above, and opacity no longer prunes input.
        // The AABB pre-cull stays valid under transforms: the drawn shape is
        // inside the transformed box, which is inside its AABB.)
        this.clipObj ??= new Path2D(this.clipData);
        if (declareTransformed(el)) {
            // A declare transform (own or ancestral) on the chain: full inversion.
            const p = throughTransforms(el, cx, cy);
            return carveHitCtx().isPointInPath(this.clipObj, p.x, p.y);
        }
        // No declare transform, but possibly a foreign uniform scale from an
        // embedding host page — the rect/layout ratio unwinds exactly that.
        const k = el.offsetWidth > 0 ? r.width / el.offsetWidth : 1;
        return carveHitCtx().isPointInPath(this.clipObj, (cx - r.left) / k, (cy - r.top) / k);
    }
    /** Whether a point in the view's own frame is inside its path clip, for the
     *  hit walk (interaction.ts): the same path the browser clips hits by. */
    insideClip(lx, ly) {
        if (this.clipData === null)
            return lx >= 0 && ly >= 0 && lx < this.element.offsetWidth && ly < this.element.offsetHeight;
        this.clipObj ??= new Path2D(this.clipData);
        return carveHitCtx().isPointInPath(this.clipObj, lx, ly);
    }
    /** True when this surface opts out of its parent's box-clip (ignoreClip). */
    ignoresClip = false;
    /** The lazy inner clip container (see setBoxClip), discovered BY SELECTOR so
     *  either side of the seam can find or materialize it — the parent (a clip
     *  arriving over exempt children) or the child (ignoreClip flushed after the
     *  insert). Every ordinary child lives inside it, the exempt ones stay on
     *  the outer element, and the outer keeps ALL decoration exactly as before
     *  (radius rounds paint; the box-shadow silhouette is the outer's).
     *  Pay-per-use: an app that never writes ignoreClip keeps today's
     *  single-element realization untouched. */
    get clipBox() {
        return this.element.querySelector(":scope > [data-declare-clipbox]");
    }
    setIgnoreClip(on) {
        this.ignoresClip = on;
        const el = this.element;
        if (on) {
            el.dataset.declareIgnoreclip = "1";
            const p = el.parentElement;
            if (p !== null) {
                // adopted into a clip box before the flag flushed? hoist to the outer
                if (p.dataset.declareClipbox === "1" && p.parentElement !== null)
                    p.parentElement.appendChild(el);
                // parent still single-element box-clipped? materialize its partition now
                else if (p.style.overflow === "clip")
                    ensureClipBoxFor(p);
            }
        }
        else if (el.dataset.declareIgnoreclip) {
            delete el.dataset.declareIgnoreclip;
        }
    }
    setBoxClip(on) {
        // clip arriving AFTER an exempt child was inserted: materialize the box now
        if (on && this.clipBox === null && this.element.querySelector(":scope > [data-declare-ignoreclip]") !== null)
            ensureClipBoxFor(this.element);
        // The box-clip is CONTAINMENT, not just paint (backend.ts): `overflow:
        // clip` clips pixels AND hit-testing to the box (rounded — it follows
        // border-radius), makes the element a non-scroll-container that no
        // focus/script/scrollIntoView can shift, and removes the children's
        // contribution to every ancestor's scrollable overflow — so a child
        // parked beyond a clipped box (the calendar's detail panel; a clipped
        // App frame) can never grow the document a scroll extent. `clip`, not
        // `hidden`: a hidden box is still a scroll container. The box tracks
        // automatically — no per-resize re-derive.
        // A scroller already clips to its box, and its overflow is its scroll:
        // the shorthand written over it would take the scroll away (both turned
        // on in one step left a pane that would not scroll). Its clip is kept as
        // a fact, and written when the scroll comes off (applyScrollStyle).
        if (this.clipBox !== null)
            this.clipBox.style.overflow = on ? "clip" : "";
        else if (!(this.scrollYOn || this.scrollXOn))
            this.element.style.overflow = on ? "clip" : "";
        const was = this.boxClipped;
        this.boxClipped = on;
        if (on !== was)
            this.rerasterClipped();
    }
    /** Whether `clip = true` holds this surface's drawing to its box (rasterize). */
    boxClipped = false;
    /** A clipped drawing's raster is cut to the box, so a new clip or a new box
     *  re-rasters it — only when its ink reaches past the box, the one case the
     *  cut changes anything; once per turn, so a width and a height set together
     *  (or a drawing that re-records on the resize anyway) cost one raster. */
    rerasterOwed = false;
    rerasterClipped() {
        if (this.rerasterOwed || this.drawEl === null || this.drawing === null || this.drawing.bounds == null)
            return;
        const b = this.drawing.bounds;
        if (b.x >= 0 && b.y >= 0 && b.x + b.w <= this.frameW && b.y + b.h <= this.frameH)
            return;
        this.rerasterOwed = true;
        const recorded = this.drawing;
        queueMicrotask(() => {
            this.rerasterOwed = false;
            // a re-recording since rasterized itself at the new box
            if (this.gone || this.drawing !== recorded || this.drawEl === null)
                return;
            if (!this.shown) {
                this.drawOwed = true;
                return;
            }
            this.rasterize();
        });
    }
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
                PAGE_WATCH?.program();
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
                el.scrollTop = t;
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
                    el.scrollTop = again;
                if (el.clientHeight > 0 && Math.abs(el.scrollTop - w) > 0.5)
                    this.scrollReport?.(el.scrollTop);
            });
        }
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
            if (Math.abs(page.scrollX - t) > 0.5)
                page.scrollTo({ top: page.scrollY, left: t, behavior });
            return;
        }
        if (Math.abs(el.scrollLeft - t) > 0.5) {
            if (glide)
                el.scrollTo({ left: t, behavior });
            else
                el.scrollLeft = t;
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
        if (this.pageScroller() === null)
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
        if (!this.isRoot || this.embeddedRoot)
            return null;
        return el.ownerDocument.defaultView;
    }
    scrollIntoView(align = "start", smooth = false, inset = 0) {
        // Native walks the scrollable ancestors (document included) and does the
        // offset math; block:start aligns the view to the top (the click-to-jump
        // index), block:nearest moves the minimum distance (the focus reveal).
        // align drives BOTH axes: block for a vertical scroller, inline for a
        // horizontal one — so "nearest" reveals minimally and "start" pins the
        // element to the container's leading edge (a Miller strip's left). smooth animates.
        // `inset` — land short of the top, clearing fixed chrome (location.md
        // §0.5.4): realized as scroll-margin, which native scrollIntoView honors.
        //
        // The inline axis follows `align` ONLY when some scroller above actually
        // scrolls x. A `scrolls = y` pane is `overflow-x: hidden`, and hidden is
        // still a scroll container that native scrollIntoView will shift — so a
        // "start" jump inside one whose content overran its width (one unwrapped
        // line is enough) pinned the target to the pane's LEFT edge and ate the
        // margin (docs reference, 2026-09-11). The scroll model says a y-scroller's
        // x is never the platform's to move; "nearest" on a target that fits is inert.
        // (set each time: an earlier reveal's inset is not this one's)
        this.element.style.scrollMarginTop = inset > 0 ? `${inset}px` : "";
        // the scrolls this causes are the PROGRAM's, on every scroller it moves —
        // unmarked, a smooth one's events read as the user's scroll
        PAGE_WATCH?.program();
        for (let e = this.element.parentElement; e !== null; e = e.parentElement)
            PANE_WATCH.get(e)?.program();
        const inline = this.inlineAxisScrolls() ? align : "nearest";
        this.element.scrollIntoView({ block: align, inline, behavior: smooth ? "smooth" : "auto" });
    }
    /** Does any scroller above this element scroll HORIZONTALLY? Inner panes
     *  carry Declare's own truth as their inline `overflow-x` (applyScrollStyle:
     *  `auto` iff `scrolls` includes x); the page root scrolls the document, whose
     *  width exceeds the viewport only when the App declared an x axis
     *  (applyRootSize sizes the clipped root to its extent on declared axes only). */
    inlineAxisScrolls() {
        for (let el = this.element.parentElement; el !== null; el = el.parentElement) {
            if (el.style.overflowX === "auto")
                return true;
            if (el.dataset.declareApp !== undefined) {
                const d = el.ownerDocument.scrollingElement ?? el.ownerDocument.documentElement;
                return d.scrollWidth > d.clientWidth;
            }
        }
        return false;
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
    linkEl = null;
    setScrollbar(on) {
        const el = this.element;
        if (on) {
            delete el.dataset.declareNobar;
            return;
        }
        ruleNoScrollbar(el.ownerDocument);
        el.dataset.declareNobar = "";
    }
    hasNativeLink() { return this.linkEl !== null; }
    setLink(href, label = "") {
        // linkBase "" = an EMBEDDED app (§0.9): fragment refs realize NO native
        // anchor — one inside an island would target the host page's fragment
        // and copy-link would copy a lie. Routing is untouched (the input walk
        // follows); external links keep their real anchors.
        if (href === "" || !allowedRef(href) || (href.startsWith("#") && this.linkBase === "")) {
            this.linkEl?.remove();
            this.linkEl = null;
            return;
        }
        if (this.linkEl === null) {
            const a = this.element.ownerDocument.createElement("a");
            const s = a.style;
            s.position = "absolute";
            s.left = "0";
            s.top = "0";
            s.right = "0";
            s.bottom = "0";
            s.zIndex = "1"; // above sibling content within this box
            s.color = "transparent"; // it has no text of its own
            a.addEventListener("click", (e) => {
                if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey)
                    e.preventDefault();
            });
            this.linkEl = a;
            this.element.appendChild(a);
            // its z-index is "above sibling content within this box" — kept within
            // it: the view is a stacking context of its own, so the anchor never
            // stacks over what paints above the view (an overlay's menu, a popover)
            // and takes the presses meant for it
            this.element.style.isolation = "isolate";
        }
        const loc = this.element.ownerDocument.location;
        this.linkEl.href = href.startsWith("#")
            ? (this.linkBase ?? loc.pathname + loc.search) + href
            : href;
        if (label !== "")
            this.linkEl.setAttribute("aria-label", label);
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
            this.updateCarved(); // pointer-events back to the sink-derived state
            this.refreshTouchAction(); // the root default owns the gesture surface
            this.pageBounce();
            return;
        }
        const any = this.scrollYOn || this.scrollXOn;
        el.style.overflowY = this.scrollYOn ? "auto" : any ? "hidden" : "";
        el.style.overflowX = this.scrollXOn ? "auto" : any ? "hidden" : "";
        // a box clip outlives the scroll: clearing the axes cleared it too
        if (!any && this.boxClipped && this.clipBox === null)
            el.style.overflow = "clip";
        // A scroller's content group ISOLATES blending (compositing.md §4.1) —
        // CSS overflow alone creates no stacking context, so a `multiply` child
        // would blend right through the pane. Declaration order is already paint
        // order here (absolute children, no z-index), so the new context cannot
        // reorder anything; the perceptual suite pins that.
        el.style.isolation = any ? "isolate" : "";
        const ob = el.style;
        if (any) {
            el.dataset.declareScroll = "1"; // a native scroller — its offset is preserved across a DOM move (insertChild)
            ob.overscrollBehavior = ""; // clear any shorthand from a previous axis pair
            ob.overscrollBehaviorX = this.scrollXOn ? "contain" : "auto";
            ob.overscrollBehaviorY = this.scrollYOn ? "contain" : "auto";
            el.style.touchAction = paneTouchAction(el);
            // A scroll container accepts pointer/wheel events (its children stay
            // inert, so clicks still resolve to the sink under the pointer). Native
            // wheel then drives the box directly: abs children DO register
            // scrollable overflow, so the browser scrolls, momentums, and
            // rubber-bands with no manual offset math.
            el.style.pointerEvents = "auto";
            // The scrollbar is browser-drawn chrome sitting on THIS box — the same
            // rule as an editable's (applyEditScheme): scheme from the box's own
            // resolved fill, so a dark pane gets a light thumb whatever the page
            // scheme says. Unfilled/gradient keeps the platform default.
            this.applyScrollScheme();
        }
        else {
            el.style.colorScheme = "";
            ob.overscrollBehavior = "";
            ob.overscrollBehaviorX = "";
            ob.overscrollBehaviorY = "";
            el.style.pointerEvents = "none";
            delete el.dataset.declareScroll;
            this.refreshTouchAction(); // back to whatever this view's own claim says
        }
    }
    scrollListener;
    scrollReport;
    scrollXReport;
    setRowCount(n) {
        // a row count and index are a grid's (ARIA allows them nowhere else); an item
        // of a list or a list box says its place with aria-posinset (semantics-dom.ts)
        if (n !== null && !GRIDDY.has(this.element.getAttribute("role") ?? ""))
            return;
        if (n === null)
            this.element.removeAttribute("aria-rowcount");
        else
            this.element.setAttribute("aria-rowcount", String(n));
    }
    setRowIndex(i) {
        if (i !== null && !GRIDDY.has(this.element.getAttribute("role") ?? ""))
            return;
        if (i === null)
            this.element.removeAttribute("aria-rowindex");
        else
            this.element.setAttribute("aria-rowindex", String(i));
    }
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
    userScrollByTouch() { return this.pageScroller() !== null ? (PAGE_WATCH?.touchDriven() ?? false) : (this.scrollWatch?.touchDriven() ?? false); }
    scrollbarHeld() { return this.pageScroller() !== null ? (PAGE_WATCH?.barHeld() ?? false) : (this.scrollWatch?.barHeld() ?? false); }
    wheelXListener;
    scrollXListener;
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
    setRichContent(blocks, selectable, width, onResize, onLink, onSlots) {
        return setRichContent(this, blocks, selectable, width, onResize, onLink, onSlots);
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
            // Back to the painted-UI default: pointer-inert. (Selection needs no
            // reset — under the subtractive realization nothing was ever written
            // on this box, and an island's interior selects by platform default.)
            s.pointerEvents = "none";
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
    setInput(sink, wants) {
        if (sink !== null)
            SINKS.set(this.element, sink);
        else
            SINKS.delete(this.element);
        if (sink !== null && wants !== undefined)
            WANTS.set(this.element, wants);
        else
            WANTS.delete(this.element);
        // Declaring a handler CLAIMS from the browser exactly what that handler
        // needs to fire (refreshTouchAction realizes it as this element's
        // touch-action, covering the subtree by CSS's own chain rule).
        this.refreshTouchAction();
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
        if (gate && this.holdGateListener === undefined) {
            this.holdGateListener = (e) => { if (fingerHeldByDrag() && e.cancelable)
                e.preventDefault(); };
            this.element.addEventListener("touchmove", this.holdGateListener, { passive: false });
        }
        else if (!gate && this.holdGateListener !== undefined) {
            this.element.removeEventListener("touchmove", this.holdGateListener);
            this.holdGateListener = undefined;
        }
        // a drag owner is marked, so a pane that is one, or sits inside one, pans
        // only on its own axes (paneTouchAction) and a pinch-zoomed page's relaxing
        // rule leaves the claim alone
        const wasDrag = this.element.dataset.declareDrag !== undefined;
        if (gate)
            this.element.dataset.declareDrag = "1";
        else
            delete this.element.dataset.declareDrag;
        if (gate !== wasDrag) {
            if (this.element.dataset.declareScroll !== undefined)
                this.element.style.touchAction = paneTouchAction(this.element);
            this.element.querySelectorAll("[data-declare-scroll]").forEach((p) => { p.style.touchAction = paneTouchAction(p); });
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
        const st = this.element.style;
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
        const wantsWheel = sink !== null && wants?.wantsWheel === true;
        if (wantsWheel && this.wheelListener === undefined) {
            const el = this.element;
            this.wheelListener = (e) => {
                // Nearest claim wins, and delegation beats a claim: walk from the real
                // target up to this element — an intervening native scroller keeps its
                // wheel along an axis it scrolls (a `scrolls` pane inside a claiming
                // subtree still scrolls; one that scrolls only up and down lets a sideways
                // wheel go on to the claim, a Carousel's scrolling pages, and the reverse),
                // a nearer onWheel view has already taken it, an editable or an island
                // keeps its native interior.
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
                    if (WANTS.get(t)?.wantsWheel === true)
                        return;
                }
                const s = SINKS.get(el);
                if (s === undefined)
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
            el.addEventListener("wheel", this.wheelListener, { passive: false });
        }
        else if (!wantsWheel && this.wheelListener !== undefined) {
            this.element.removeEventListener("wheel", this.wheelListener);
            this.wheelListener = undefined;
        }
        this.updateCarved();
    }
    wheelListener;
    holdGateListener;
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
        const w = WANTS.get(el);
        let ta = "";
        if (w?.wantsTouch === true)
            ta = "none";
        // The PINCH claim (compositing.md §II.2): declaring the onPinch family
        // retires exactly the browser's pinch — `pan-x pan-y` keeps single-finger
        // pan with the enclosing regime (the same narrowing `claim = x` performs
        // for drags). Composed with an unheld drag claim below: drag takes the
        // claimed pan axis, pinch takes pinch-zoom, and what remains is the
        // cross-axis pan (or nothing).
        else if (w?.wantsPinch === true && !(w?.wantsDrag === true && w?.wantsHold !== true))
            ta = "pan-x pan-y";
        // A drag view that ALSO holds is HOLD-GATED (ruled 2026-07-29): it claims
        // nothing at touchdown — the quick swipe stays the browser's pan — and
        // takes the finger only when the hold fires (the non-passive touchmove
        // suppressor below, keyed on input.ts holdCaptureActive).
        else if (w?.wantsDrag === true && w?.wantsHold !== true) {
            // The axis-scoped claim (claim-surface.md, D8 RULED): `claim = x`
            // keeps vertical pan with the enclosing regime — the browser's own
            // arbitration runs the cross axis natively.
            ta = w.claimAxis === "x" ? "pan-y pinch-zoom" : w.claimAxis === "y" ? "pan-x pinch-zoom" : "pinch-zoom";
            // …and a drag view that ALSO pinches keeps the drag's pan claim and
            // retires pinch-zoom too: what remains is the cross-axis pan, or none.
            if (w?.wantsPinch === true) {
                ta = w.claimAxis === "x" ? "pan-y" : w.claimAxis === "y" ? "pan-x" : "none";
            }
        }
        else if (this.isRoot) {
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
                el.style.touchAction = "manipulation";
                return;
            }
            // pan stays with the user exactly when the page has somewhere to go:
            // the REALIZED root box (frame stretched to content on scroll axes)
            // against the live viewport
            const de = el.ownerDocument.documentElement;
            const effW = this.scrollXOn ? Math.max(this.frameW, this.extentW) : this.frameW;
            const effH = this.scrollYOn ? Math.max(this.frameH, this.extentH) : this.frameH;
            ta = effW > de.clientWidth + 1 || effH > de.clientHeight + 1 ? "manipulation" : "pinch-zoom";
        }
        el.style.touchAction = ta;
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
    setEditable(spec) {
        if (spec === null) {
            this.editEl?.remove();
            this.editEl = null;
            this.edit = null;
            return;
        }
        const tag = spec.multiline ? "textarea" : "input";
        let el = this.editEl;
        const fresh = el === null || el.tagName.toLowerCase() !== tag;
        // An input swapped for a textarea (multiline arriving after the field was
        // made) while it holds focus: the swap is not the person leaving the field.
        // Its blur is not reported, and the focus moves to the new element
        // (Presentify run 5: a text box focused in onInit lost focus to its own
        // swap a moment later, and an onBlur that ended the edit ended it).
        const hadFocus = fresh && el !== null && document.activeElement === el;
        if (fresh) {
            if (hadFocus)
                SWAPPING = true;
            try {
                el?.remove();
            }
            finally {
                SWAPPING = false;
            }
            el = document.createElement(tag);
            const s = el.style;
            // Fill the surface box; transparent so the view's own box paint shows
            // through, and interactive (it IS the editable). No native chrome.
            s.position = "absolute";
            s.left = "0";
            s.top = "0";
            s.width = "100%";
            s.height = "100%";
            s.margin = "0";
            s.padding = "0";
            s.border = "0";
            s.boxSizing = "border-box";
            s.background = "transparent";
            s.outline = "none";
            // An editable opts back INTO selection (the root turned it off); the
            // caret/selection is the whole point of a text field.
            s.userSelect = "text";
            s.webkitUserSelect = "text";
            s.touchAction = "auto";
            s.resize = "none";
            // interactive (it IS the editable), unless the author said pointerEvents = "none"
            s.pointerEvents = this.pointerOff() ? "none" : "auto";
            // Native scrollbar for a scrolling code field (the platform's own).
            const self = el;
            // what the person does to the text: checked before it lands where the
            // platform says beforehand, reported after it lands either way (editable-input.ts)
            wireEditableInput(self, () => this.edit);
            el.addEventListener("focus", () => { if (!SWAPPING)
                this.edit?.onFocus(); });
            el.addEventListener("blur", () => { if (!MOVING_FOCUS && !SWAPPING)
                this.edit?.onBlur(); });
            watchSelection(el, (s, e) => this.edit?.onSelect?.(s, e));
            el.addEventListener("keydown", (e) => {
                const k = e;
                if (k.key !== "Enter" || k.isComposing)
                    return;
                const ml = this.edit?.multiline ?? false;
                if (!ml) {
                    this.edit?.onEnter?.();
                    return;
                }
                // a multi-line field that submits on Return: Shift-Return is the line break
                if (this.edit?.enterSubmits === true && !k.shiftKey) {
                    k.preventDefault();
                    this.edit?.onEnter?.();
                }
            });
            this.element.appendChild(el);
            this.editEl = el;
            if (hadFocus) {
                SWAPPING = true;
                try {
                    el.focus({ preventScroll: true });
                }
                finally {
                    SWAPPING = false;
                }
            }
        }
        if (el === null)
            return;
        // a new element (first, or an input swapped for a textarea) has none of the
        // previous spec's properties: everything is applied to it
        const prev = fresh ? null : this.edit;
        this.edit = spec;
        setEditableValue(el, spec.value); // only when it differs, never mid-composition, the caret kept
        // Dirty-guarded against the previous spec: syncEditable pushes the WHOLE
        // spec on any model change, and re-applying an unchanged style is not
        // free — applyEditStyle runs a fontMetrics MEASURE per call, and every
        // style write invites a recalc. The scrub bench (recycled editor cells)
        // made the blanket reapply visible.
        if (prev === null || prev.spellcheck !== spec.spellcheck || prev.purpose !== spec.purpose || prev.concealed !== spec.concealed || prev.enterHint !== spec.enterHint)
            applyPurpose(el, spec.purpose, spec.concealed, spec.spellcheck, spec.enterHint ?? "");
        if (prev === null || insetCss(prev.padding) !== insetCss(spec.padding))
            el.style.padding = insetCss(spec.padding);
        if (prev === null || prev.caret !== spec.caret)
            applyCaret(el, spec.caret !== false);
        // no-wrap = one line per line + horizontal scroll (both native to a textarea
        // whose wrap attribute is "off"); soft = the wrapping default.
        if (el instanceof HTMLTextAreaElement && (prev === null || prev.wrap !== spec.wrap)) {
            el.wrap = spec.wrap ? "soft" : "off";
            el.style.whiteSpace = spec.wrap ? "pre-wrap" : "pre";
            el.style.overflow = "auto";
        }
        if (prev === null || prev.placeholder !== spec.placeholder)
            el.placeholder = spec.placeholder;
        if (prev === null || (prev.disabled === true) !== (spec.disabled === true))
            el.disabled = spec.disabled === true;
        if (prev === null || !editStyleEq(prev.style, spec.style))
            applyEditStyle(el, spec.style);
        applyEditScheme(el, this.fillV);
    }
    applyEditableText(text) {
        if (this.editEl !== null)
            applyEditableText(this.editEl, text);
    }
    /** The caret/selection write half (TextInput.select, #22): land the range on
     *  the native element. For a collapsed range at either extreme, bring the
     *  caret's end of the box into view — the platform reveals mid-text carets
     *  itself once typing starts. */
    setSelection(start, end) {
        const el = this.editEl;
        if (el === null)
            return;
        const len = el.value.length;
        const s = Math.max(0, Math.min(len, start));
        const e = Math.max(0, Math.min(len, end));
        try {
            el.setSelectionRange(s, e, "forward");
        }
        catch {
            return;
        } // input types without selection
        if (s === e) {
            if (e <= 0) {
                el.scrollTop = 0;
                el.scrollLeft = 0;
            }
            else if (e >= len) {
                el.scrollTop = el.scrollHeight;
            }
        }
    }
    activateEditable(active) {
        if (this.editEl === null)
            return;
        if (active)
            this.editEl.focus({ preventScroll: true }); // the focus service reveals (planes.md §14), bounded by contexts
        else
            this.editEl.blur();
    }
    /** The text as written, and whether this run is capitalized by us (below). */
    rawText = "";
    capitalized = false;
    setText(text) {
        this.rawText = text;
        if (this.clampRule !== null) {
            this.renderClamped();
            return;
        }
        this.textRun().textContent = this.capitalized ? transformText(text, "capitalize") : text;
    }
    /** A CLAMPED run's rule (`maxLines`): the run is cut by the shared rule and
     *  keeps its whole text in the page — text-clamp.ts, a module of its own. */
    clampRule = null;
    renderClamped() { renderClamped(this.textRun(), this.rawText, this.clampRule, this.frameW - this.textPadX); }
    /** The run's horizontal insets together (TextStyle padLeft + padRight). */
    textPadX = 0;
    /** The text-run style values setTextStyle last wrote (put), for the properties
     *  it alone writes; width (padded below) and userSelect (the selection flush)
     *  have other writers and are written plainly. */
    textWritten = null;
    setTextStyle(st) {
        const s = this.textRun().style;
        // what this method last wrote to the run: a push writes only the properties
        // whose values changed (an animated color or size is one of some twenty)
        const w = (this.textWritten ??= Object.create(null));
        // PADDING: the run sits at the leading insets and, where it fills the box,
        // spans the box less both horizontal ones — so it wraps, aligns and clamps
        // inside the padding, as the canvas and the Mac lay it.
        const pl = st.padLeft ?? 0, pr = st.padRight ?? 0;
        this.textPadX = pl + pr;
        put(s, w, "left", pl + "px");
        put(s, w, "top", (st.padTop ?? 0) + "px");
        // The EFFECTIVE family, not the authored one: OpenType figures ride the
        // family name (font-features.ts), and this element must paint in the family
        // the shared measurer measured, or its width is a lie.
        put(s, w, "fontFamily", effectiveFamily(st));
        put(s, w, "fontSize", st.fontSize + "px");
        put(s, w, "fontWeight", cssWeight(st.fontWeight));
        put(s, w, "fontStyle", st.italic ? "italic" : "normal");
        put(s, w, "letterSpacing", st.letterSpacing === 0 ? "normal" : st.letterSpacing + "px");
        // A gradient text-fill clips a background to the glyphs (the canvas backend
        // realizes the same ramp over the box); a solid fill is the plain color.
        const tf = st.textFill;
        if (tf != null && isGradient(tf)) {
            put(s, w, "backgroundImage", gradientCss(tf));
            s.webkitBackgroundClip = "text";
            put(s, w, "backgroundClip", "text");
            s.webkitTextFillColor = "transparent";
            put(s, w, "color", "transparent");
        }
        else {
            put(s, w, "backgroundImage", "");
            put(s, w, "backgroundClip", "");
            s.webkitTextFillColor = "";
            // A SOLID fill is a Color, and it overrides `textColor` — "like the box
            // `fill` but for the letters" (schema.ts). Every renderer read the gradient
            // arm and dropped this one, so `textFill = #E4572E` did nothing anywhere.
            put(s, w, "color", colorToCss(typeof tf === "number" ? tf : st.color));
        }
        const sh = st.shadow ?? null;
        put(s, w, "textShadow", sh === null ? "" : `${sh.dx}px ${sh.dy}px ${sh.blur}px ${colorToCss(sh.color)}`);
        // Typographical treatments — set every frame (default clears a stale value):
        const ol = st.textStroke;
        s.webkitTextStroke = ol != null ? `${ol.width}px ${colorToCss(ol.color)}` : "";
        put(s, w, "paintOrder", ol != null ? "stroke fill" : "");
        // CAPITALIZE IS APPLIED TO THE TEXT, not by CSS: Chrome decides whether a
        // word starts by the character BEFORE it in document order, across separate
        // elements — absolutely positioned or not, whatever the display or
        // containment — so a label after any other text ("capitalize", then "hand
        // and wool") lost its first capital. The shared transformText is what the
        // canvas and the Mac paint, and what the measurer measured. Upper and lower
        // case do not depend on context and stay CSS.
        const cap = st.textTransform === "capitalize";
        s.textTransform = cap ? "none" : st.textTransform ?? "none";
        if (cap !== this.capitalized) {
            this.capitalized = cap;
            this.textRun().textContent = cap ? transformText(this.rawText, "capitalize") : this.rawText;
        }
        put(s, w, "fontVariant", st.smallCaps ? "small-caps" : "normal");
        put(s, w, "textDecoration", ((st.underline ? "underline " : "") + (st.strike ? "line-through" : "")).trim() || "none");
        // Wrapping: a bounded box wraps (`pre-wrap`) and the run fills the box
        // width so the browser breaks lines; an unbounded run stays a single line
        // (`pre`) and shrinks to content. (Canvas wrapping via pretext is its own rung.)
        put(s, w, "whiteSpace", st.wrap ? "pre-wrap" : "pre");
        const align = st.align ?? "left";
        put(s, w, "textAlign", align);
        // The run fills the box when it must: a wrapping run (to break lines), a
        // non-left single line (so textAlign has a box to align within), or a
        // gradient fill — laid over the view's box, as a box fill is, and as the
        // canvas and the Mac lay it, not over just the letters. A plain left run
        // stays shrink-to-content, preserving auto-size.
        s.width = st.wrap || align !== "left" || (tf != null && isGradient(tf)) ? "100%" : "";
        // LINE CLAMP: cut by the shared rule (text-clamp.ts), never the browser's
        // own, which loses its ellipsis off centred and right-aligned lines. A
        // non-wrapping run under a clamp is a one-line ellipsis: it still needs the
        // box's width to know where.
        const clamp = st.maxLines != null && st.maxLines > 0 ? st.maxLines : 0;
        if (clamp > 0) {
            // the run wraps into exactly the kept lines (renderClamped)
            s.width = "100%";
            put(s, w, "overflow", "hidden");
            put(s, w, "whiteSpace", st.wrap ? "pre-wrap" : "pre");
            this.clampRule = { max: clamp, wrap: st.wrap === true, font: fontString(st), letterSpacing: st.letterSpacing, transform: st.textTransform };
            this.renderClamped();
        }
        else {
            put(s, w, "overflow", "");
            if (this.clampRule !== null) {
                this.clampRule = null;
                this.textRun().textContent = this.capitalized ? transformText(this.rawText, "capitalize") : this.rawText;
            }
        }
        if (s.width === "100%" && this.textPadX > 0)
            s.width = `calc(100% - ${this.textPadX}px)`;
        // Pin the first baseline to the font ascent: a line-height of exactly
        // ascent+descent leaves no half-leading, so DOM text and the Canvas
        // backend's fillText(…, ascent) place identical glyph geometry. A declared
        // `lineHeight` (a fontSize multiplier, the Markdown convention) replaces
        // the natural box with the same round(fontSize × lineHeight) the model's
        // measure math uses; line-height then puts half the difference above each
        // line and half below, which is the rule the canvas and Mac painters follow.
        const m = fontMetrics(fontString(st));
        s.lineHeight = (st.lineHeight != null && st.lineHeight > 0
            ? Math.round(st.fontSize * st.lineHeight)
            : m.ascent + m.descent) + "px";
        // Selection, subtractive (the ruling above the class): an unselectable
        // run wears `none`; a selectable run wears NO explicit value — platform
        // default, like any web page — plus the stamp and a real pointer target
        // (an unselectable run stays pointer-inert so hits fall through to the
        // box; a selectable one must catch the selection gesture itself).
        const el = this.textRun();
        const sel = st.selectable === true;
        s.userSelect = sel ? "text" : "none";
        s.webkitUserSelect = sel ? "text" : "none";
        put(s, w, "pointerEvents", sel ? "auto" : "none");
        if (sel) {
            el.dataset.declareSelectable = "1";
            refreshSelectableRegion(el);
        }
        else
            delete el.dataset.declareSelectable;
    }
    /** The text run element, created on first use. A positioned <span> — not a
     *  bare text node — so it paints in element order with the other content
     *  (in-flow text would paint *under* positioned siblings), matching the
     *  Canvas walk's content order. */
    textRun() {
        if (this.textEl === null) {
            const el = document.createElement("span");
            const s = el.style;
            s.position = "absolute";
            s.left = "0";
            s.top = "0";
            s.whiteSpace = "pre"; // a run never wraps (wrap semantics: open question)
            // Content is pointer-inert (here and for img/drawing below): the hit
            // region is the view's geometry BOX, so a glyph run overflowing an
            // explicit box can't grow it — keeping DOM hits identical to the
            // canvas walk's box test. (A `selectable` run opts back into pointer
            // targeting in setTextStyle — the selection gesture needs the glyphs.)
            s.pointerEvents = "none";
            this.placeContent(el, this.imgEl, this.drawEl);
            this.textEl = el;
        }
        return this.textEl;
    }
    /** Insert a content element at its slot in the fixed content paint order —
     *  box raster, image, drawing, text, then child surfaces (the Canvas
     *  walk's order) —
     *  by anchoring after the last present content element that precedes it
     *  (or at the very front). Appending would be wrong for content that
     *  arrives LATE: an <img> lands asynchronously on load, after the child
     *  surfaces attached, and must not cover them (found by weather's
     *  topBar, whose bitmap covered the zip Text child). */
    placeContent(el, ...prior) {
        let anchor = this.element.firstChild;
        for (const p of prior) {
            if (p !== null)
                anchor = p.nextSibling;
        }
        this.element.insertBefore(el, anchor);
    }
    setImage(image) {
        this.imgEl?.remove();
        this.tintEl?.remove();
        this.tintEl = null;
        this.imgEl = image;
        if (this.maskUsers !== null)
            for (const u of this.maskUsers)
                u.applyMask(); // a stencil's bitmap arrived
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
            this.placeContent(image);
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
        if (this.tintColor === null || img === null || !(img instanceof HTMLImageElement)) {
            this.tintEl?.remove();
            this.tintEl = null;
            if (img !== null)
                img.style.visibility = "";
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
    setDrawing(list, owner) {
        this.drawing = list;
        this.owner = owner;
        if (this.maskUsers !== null)
            for (const u of this.maskUsers)
                u.applyMask(); // a stencil's recording (re)arrived
        if (list === null || list.bounds === null) {
            this.drawEl?.remove();
            this.drawEl = null;
            this.setRasterBytes(0);
            return;
        }
        if (this.drawEl === null) {
            const c = document.createElement("canvas");
            // a fresh <canvas> is 300x150 — 180 KB of backing store before anything
            // is drawn. rasterize() sizes it; a view that is hidden at this point
            // never gets there, and would otherwise hold that default forever
            c.width = 0;
            c.height = 0;
            c.style.position = "absolute";
            c.style.pointerEvents = "none"; // content is inert — hits are box-geometry
            // what a drawing says, its view says (its role and name, on the view's element)
            if (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__)
                c.setAttribute("aria-hidden", "true");
            this.placeContent(c, this.imgEl);
            this.drawEl = c;
            DRAWING_OF.set(c, this);
            this.watchDpr();
        }
        // hidden: owe the raster rather than make one nobody can see (setVisible)
        if (!this.shown) {
            this.drawOwed = true;
            return;
        }
        this.rasterize();
    }
    /** Rasterize the recording into this view's canvas at DENSITY k — device
     *  pixels per view unit. The CSS box stays the recording's bounds in view
     *  units, so a CSS transform above this element scales the canvas's box
     *  exactly as it scales everything else; what k decides is how many device
     *  pixels stand behind that box. k = dpr is a 1:1 raster; k = dpr × the
     *  composed scale is EXACT under the transform, which is what the at-rest
     *  feed asks for (setRasterScale). Until that feed speaks, dpr.
     *
     *  THE DOM HALF OF THE ADAPTIVE DRAW CACHE (task #28). The canvas backend
     *  replays under the live transform and the Mac host describes, so both were
     *  already exact at any scale; this backend held pixels at bounds × dpr and
     *  let CSS stretch them forever — the one renderer where a scaled drawing
     *  stayed soft. Now: stretched for the beat, exact at rest. The bytes are
     *  OBLIGATORY (retained-mode — the canvas IS the content), so the entry cap
     *  is honoured by CLAMPING density back to dpr, never by refusing to draw:
     *  a scaled drawing past the cap is soft, which is what it was before. */
    rasterize(k) {
        const c = this.drawEl;
        // The canvas box is the recording's bounds PLUS the bleed pad: blur and
        // shadow paint past the recorded shapes (bounds deliberately exclude
        // them — draw.ts), and the canvas backend's memo already overscans by
        // rasterPad; without the same pad here, a resting glow clipped to a hard
        // rectangle at this box's edge (field report 2026-09-01 finding 3 — the
        // one renderer whose drawn pixels live in a per-view canvas).
        const b0 = this.drawing.bounds;
        const pad = rasterPad(this.drawing);
        const ink = pad === 0 ? b0 : { x: b0.x - pad, y: b0.y - pad, w: b0.w + 2 * pad, h: b0.h + 2 * pad };
        // A view that clips (`clip = true`) shows none of its ink past its box, so
        // its raster stops at the box: a chart drawn from a scroll position that
        // lands later — or a long series panned mostly off-screen — would otherwise
        // ask the browser for a canvas thousands of times the view's size.
        const dpr = window.devicePixelRatio || 1;
        // …and ink too far out to raster at all (a mark at 1e9) stops at the box too: the
        // browser refuses a canvas past RASTER_MAX_DIM, and the whole drawing would go with it
        const tooFar = ink.w * dpr > RASTER_MAX_DIM || ink.h * dpr > RASTER_MAX_DIM;
        const bp = this.boxClipped || tooFar ? clipToBox(ink, this.frameW, this.frameH) : ink;
        // pixelated (setScaling): one pixel per unit, whatever the scale it is seen at
        let kk = this.pixelated() ? 1 : k ?? this.composedScale * dpr;
        const cap = rasterEntryCap(Math.max(1, window.innerWidth * dpr) * Math.max(1, window.innerHeight * dpr) * 4);
        const bytesAt = (q) => Math.ceil(bp.w * q) * Math.ceil(bp.h * q) * 4;
        if (kk > dpr && (bytesAt(kk) > cap || Math.ceil(bp.w * kk) > RASTER_MAX_DIM || Math.ceil(bp.h * kk) > RASTER_MAX_DIM
            || Math.ceil(bp.w * kk) * Math.ceil(bp.h * kk) > RASTER_MAX_AREA)) {
            domRasterClamped++;
            kk = dpr; // over the cap: soft, as before, never absent
        }
        // The box, grown out so its origin is a whole pixel of the view and its size
        // whole pixels of the raster: the canvas then maps one to one onto its box,
        // and a mark lands on the same pixel whatever box the drawing has. A box with
        // a fractional edge had the canvas stretched to fit it, by an amount that
        // changed with the box (so tightening a drawing's bounds moved what it drew),
        // and a fractional origin is rounded by the browser under a scaled view.
        // One raster pixel more on every side holds the antialiased edge of a mark
        // that ends exactly on its box (a curve's tight box would cut it).
        const x0 = Math.floor(bp.x - 1 / kk), y0 = Math.floor(bp.y - 1 / kk);
        const w = Math.max(1, Math.ceil((bp.x + bp.w - x0) * kk + 1 - 1e-6));
        const h = Math.max(1, Math.ceil((bp.y + bp.h - y0) * kk + 1 - 1e-6));
        const b = { x: x0, y: y0, w: w / kk, h: h / kk };
        // A new size allocates a new backing store; the same size keeps it and resets the context
        // (assigning a canvas's size always reallocates, even the size it has). An engine without
        // reset() takes the assignment.
        const ctx = c.getContext("2d");
        if (c.width !== w || c.height !== h || typeof ctx.reset !== "function") {
            c.width = w;
            c.height = h;
        }
        else
            ctx.reset();
        this.setRasterBytes(w * h * 4);
        this.rasterK = kk;
        const left = b.x + "px", top = b.y + "px", width = b.w + "px", height = b.h + "px";
        if (c.style.left !== left)
            c.style.left = left;
        if (c.style.top !== top)
            c.style.top = top;
        if (c.style.width !== width)
            c.style.width = width;
        if (c.style.height !== height)
            c.style.height = height;
        ctx.setTransform(kk, 0, 0, kk, -b.x * kk, -b.y * kk);
        const p = profileHook;
        if (p === null)
            replay(ctx, this.drawing);
        else {
            const t0 = performance.now();
            replay(ctx, this.drawing);
            p.rastered(this.owner, this.drawing, w, h, performance.now() - t0, [kk, 0, 0, kk, -b.x * kk, -b.y * kk]);
        }
        if (this.maskUsers !== null)
            for (const u of this.maskUsers)
                u.applyMask(); // a stencil re-rastered: its users re-export
    }
    /** The at-rest composed scale, from the view's visibility feed (backend.ts).
     *  A change re-rasterizes at the new density; the same value is a no-op. */
    setRasterScale(scale) {
        if (!(scale > 0))
            return; // a hidden view is seen at no scale: keep the last
        const dpr = window.devicePixelRatio || 1;
        // the fact is ancestor scales × dpr; keep the ancestor part so a dpr
        // change (watchDpr) recomposes rather than reuses a stale product
        this.composedScale = Math.max(1e-3, scale / dpr);
        if (this.drawing === null || this.drawing.bounds === null || this.drawEl === null)
            return;
        if (!this.shown) {
            this.drawOwed = true;
            return;
        }
        if (this.pixelated()) {
            if (this.rasterK !== 1)
                this.rasterize();
            return;
        } // (its density does not follow the scale)
        if (Math.abs(this.rasterK - scale) > 1e-3 * Math.max(1, scale))
            this.rasterize(scale);
    }
    insertChild(child, before) {
        // insertBefore both parents and MOVES an existing child — exactly the
        // seam's contract; null appends. A move relayouts the subtree, which resets
        // any native scroller's offset inside it (Chrome) — so a window raised from
        // behind would jump its scrolled interior to the origin. Snapshot the marked
        // scrollers (setScroll/setScrollX) and restore them, making a raise a pure
        // z-order change (the dock-focus expectation).
        const el = child.element;
        const scrollers = el.dataset.declareScroll ? [el] : [];
        el.querySelectorAll("[data-declare-scroll]").forEach((s) => scrollers.push(s));
        const saved = scrollers.map((s) => [s, s.scrollLeft, s.scrollTop]);
        // An ignoreClip child stays on the OUTER element (marked so ensureClipBox
        // never adopts it); ordinary children live in the clip box once one exists.
        // `before` may live in the other container — then fall back to append (the
        // partition quantizes cross-container order: exempt children stack below or
        // above the clipped set by which side of it they were declared on).
        const exempt = child.ignoresClip;
        if (exempt)
            el.dataset.declareIgnoreclip = "1";
        else if (el.dataset.declareIgnoreclip)
            delete el.dataset.declareIgnoreclip;
        if (exempt && this.clipBox === null && this.element.style.overflow === "clip")
            ensureClipBoxFor(this.element);
        const target = exempt ? this.element : (this.clipBox ?? this.element);
        // a pinned child of a pane stands in the order as its frame: the frame is
        // what moves, and what a sibling is placed before
        const inFrame = (x) => x.parentElement?.dataset.declareScrollframe !== undefined && x.parentElement.parentElement === target ? x.parentElement : x;
        const beforeEl = before === null ? null : inFrame(before.element);
        const moving = inFrame(el);
        // already there: no move (a move relayouts the subtree and costs focus care)
        if (moving.parentElement === target && (beforeEl !== null && beforeEl.parentElement === target ? moving.nextElementSibling === beforeEl : moving === target.lastElementChild))
            return;
        // A move also blurs a focused field inside the moved subtree: the native
        // blur is not the person leaving it, so it is not passed on, and the field
        // is focused again where it now is (a dialog's field while the page's
        // children re-order under it).
        keepingFocus(el, () => target.insertBefore(moving, beforeEl !== null && beforeEl.parentElement === target ? beforeEl : null));
        // a subtree arriving under a view switched off for the pointer (or leaving one)
        if (target.closest("[data-declare-pe]") !== null || el.querySelector("[data-declare-pe]") !== null)
            refreshPointerBelow(el);
        for (const [s, l, t] of saved) {
            if (s.scrollLeft !== l)
                s.scrollLeft = l;
            if (s.scrollTop !== t)
                s.scrollTop = t;
        }
        // an ignoreScroll child's realization depends on the ancestry it just
        // gained — resolve it now that the context exists, and any pinned element
        // of its tree that waited for the tree to reach the document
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
            if (el.matches(LAYER_WOULD_CHANGE) || el.querySelector(LAYER_WOULD_CHANGE) !== null)
                unpromoteAbove(el);
        }
    }
    watchVisibility(cb) {
        this.unwatchVisibility?.();
        this.unwatchVisibility = observeVisibility(this.element, cb);
        return () => { this.unwatchVisibility?.(); this.unwatchVisibility = null; };
    }
    refreshVisibility() {
        if (this.unwatchVisibility !== null)
            refreshObserved(this.element);
    }
    unwatchVisibility = null;
    /** The root's input router: its window listeners go with the program. */
    stopInput = null;
    destroy() {
        this.gone = true;
        this.stopInput?.();
        this.stopInput = null;
        // a pane's scroll watch listens on the window for keys: it goes with the pane
        if (this.scrollWatch !== undefined) {
            this.scrollWatch.stop();
            PANE_WATCH.delete(this.element);
            this.scrollWatch = undefined;
        }
        this.unwatchDpr?.();
        this.unwatchDpr = null;
        this.unwatchVisibility?.();
        this.unwatchVisibility = null;
        this.richObserver?.disconnect();
        this.onRichResize = undefined;
        this.onRichSlots = undefined;
        CARVED.delete(this.element);
        if (TRANSFORMS.delete(this.element))
            liveTransforms--;
        this.setRasterBytes(0); // its drawing's backing store goes with it
        this.element.remove();
    }
    /** The backing store this surface's drawing holds, kept in the renderer's totals. */
    setRasterBytes(n) {
        if (this.rasterBytes > 0)
            domDrawings--;
        if (n > 0)
            domDrawings++;
        domRasterBytes += n - this.rasterBytes;
        this.rasterBytes = n;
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
/** Each scrolling pane's watcher, by its element — a scrollIntoView marks every
 *  scroller it will move. */
const PANE_WATCH = new WeakMap();
export function setPageScrollWatch(w) { PAGE_WATCH = w; }
// What a view is to assistive technology, on its own element (semantics-dom.ts):
// the attributes last written are removed when the next set no longer has them.
// Attached only in a build that carries the layer, so a build without it — a
// canvas game carries this module for its fields — carries none of it.
if (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) {
    const SEM = new WeakMap();
    function setSemantics(attrs) {
        // a field says it on its native editable, which is what holds the focus; a
        // view that is a link, on the <a> that covers it — what is focused and followed
        // (its role there, so a button that navigates is one control, not two)
        const own = this;
        const el = own.editEl ?? own.linkEl ?? this.element;
        const last = SEM.get(this);
        // written to another element last time (a link that arrived since): take them off it
        if (last !== undefined && last.el !== el && last.attrs !== null)
            for (const k of Object.keys(last.attrs))
                last.el.removeAttribute(k);
        const was = last !== undefined && last.el === el ? last.attrs : null;
        if (was !== null)
            for (const k of Object.keys(was))
                if (attrs === null || !(k in attrs))
                    el.removeAttribute(k);
        if (attrs !== null)
            for (const [k, v] of Object.entries(attrs))
                if (was?.[k] !== v)
                    el.setAttribute(k, v);
        if (attrs !== null && "tabindex" in attrs)
            el.style.outline = "none"; // the focus ring is Declare's own
        SEM.set(this, { el, attrs });
    }
    DomSurface.prototype.setSemantics = setSemantics;
    // a view faded to nothing is hidden from assistive technology, as it is from
    // the eye — at the crossing only, so a fade writes the attribute twice at most
    const FADED = new WeakSet();
    DomSurface.prototype.setFaded = function (faded) {
        if (faded === FADED.has(this))
            return;
        if (faded) {
            FADED.add(this);
            this.element.setAttribute("aria-hidden", "true");
            return;
        }
        FADED.delete(this);
        const sem = SEM.get(this);
        if (!(sem?.el === this.element && sem.attrs?.["aria-hidden"] === "true"))
            this.element.removeAttribute("aria-hidden");
    };
}
//# sourceMappingURL=dom-backend.js.map