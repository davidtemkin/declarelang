// classes/view — View: a box in the tree, with its geometry, its paint, its transform, its
// scrolling, and what it takes part in (layout, the pointer, focus, accessibility, navigation).
//
// The attribute table is the class: each attribute's default and kind, and what a change does at
// the host (`put`, by handle, through the renderer). Attributes are grouped by concern below; each
// group says what it covers. An attribute marked `pending` is held but its behavior is not carried
// by the engine yet (engine.md, Progress) — a development build says so when a program writes it.
//
// BLOCK LAYOUT. Geometry, the transform, scrolling and visibility are block cells (numbers and
// booleans), at offsets every subclass keeps (describe.ts): the kernel reads them for its native
// layouts, extents and visibility (`kernelViewLayout` below hands it those offsets).
/** A cursor as CSS names it: `ewResize` is "ew-resize" (the renderers and the Mac host speak CSS's). */
const cssCursor = (c) => (typeof c === "string" && c !== "inherit" ? c.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase()) : "");
import { cssDirection, languageDirection } from "../text-direction.js";
import { formulaRefuses } from "../engine/values.js";
import { themeSetter } from "../engine/adjust.js";
import { maySet } from "../engine/template.js";
import { noteOverlay, overlayGone } from "../outside.js";
import { onScreenOf, apparentScaleOf, visibleRectOf } from "../engine/visibility.js";
import { visibleTurned, wantVisible, watchGoing, shouldHold } from "../engine/exit.js";
import { bindIdentity } from "../engine/identity.js";
import { noteMatchKey, counterpart, matched } from "../engine/match.js";
import { applyScrollBehavior } from "../scroll-behavior.js";
import { focusedOf, containsFocusOf } from "../engine/facts.js";
import { outsideMethods } from "../engine/data.js";
import { rowIndexOf, addChild, raiseChild } from "../engine/replicate.js";
import { objectOf, handleOf, creatingProps, providePaintGuests } from "../engine/objects.js";
import { build, realize, realizeWaiting, realizeUnder, DEFERRAL, discard, waitingToBuild } from "../engine/build.js";
import { hitAt, boxContains, rootFrameBox, rootTransform, transformBetween, rootFrameOrigin, noteUserScroll } from "../interaction.js";
import { markReach, provideReachGuests } from "../engine/reach.js";
import { keyDefaulted } from "../view-facts.js";
import { afterSettle, untracked, settlePending, isSettling } from "../reactive.js";
import { defineClass, setViewFixed } from "../engine/describe.js";
import { RD, shown, whenShown } from "../engine/host.js";
import { kids, parentOf, alive, tmplOf, rootOf, forgetIn, forgetAt, onForget, PAINTS_IN, paintsElsewhere, inFront, liftsIn, WISHED, side as SIDE_VALUES } from "../engine/store.js";
import { kidsChanged } from "../engine/extent.js";
import { layoutKidsChanged } from "../engine/layout.js";
import { reportedLength } from "../engine/stack-pass.js";
import { readKids, homeOf } from "../engine/extent.js";
import { value, num, read, write, LANDING } from "../engine/values.js";
import { fromParts } from "../affine.js";
import { filterList, insetSides } from "../value.js";
import { Node } from "./node.js";
import { hoveredOf, pressedOf, rewireInput } from "../engine/input.js";
import { bindAutoExtent } from "../engine/extent.js";
import { fromParentHeard } from "../engine/setter.js";
import { bindLayout, layoutMember, cancelLayout, alignsAcross, placesAcross } from "../engine/layout.js";
import { bindDraw } from "../engine/drawing.js";
import { addClassRule, ruleComputing, noteContentRead, addInternalRule, retireRule } from "../engine/rules.js";
import { kernel, isTracking } from "../reactive.js";
import { slotTaken, refuseNoContentLength } from "../engine/place-pass.js";
import { noteNegative } from "../engine/negative-size.js";
import { strokeEqual, fillEqual, shadowEqual, backdropEqual, filtersEqual } from "../value.js";
import { DeclareError } from "../errors.js";
import { visibleRows, isVirtualized, rowOfItem, rowOfView, scrollRowNow, scrollItemNow } from "../engine/list-facts.js";
import { markStencil } from "../engine/drawing.js";
import { contractGaps, contractMessage } from "../a11y-roles.js";
import { provide, selectableHere, provideSelects } from "../engine/provide.js";
import { installScrollAnchor, noteScrollRequest, dropWaitingScroll, provideScrollPut } from "../engine/scroll-anchor.js";
import { isMaskGradient } from "../value.js";
/** Does this build carry the accessibility layer (build-flags.d.ts: off, by `accessibility = false`)? */
// ── what other parts of the runtime ask of a view ────────────────────────────────────────────
/** The room inside `h`'s padding along an axis (tracked): what its children's percentages and
 *  alignments are taken from. Not floored: an unpadded box is its size as written. */
export function contentBox(h, axis) {
    // (the floor guards the inset, not the author — main's: an unpadded view answers its extent exactly
    // as written, a degenerate negative width included; an inset deeper than the box floors at 0)
    const raw = read(h, axis), inset = read(h, axis === "width" ? "$insetX" : "$insetY");
    return inset === 0 ? raw : Math.max(0, raw - inset);
}
/** `h`'s footprint: the box its own transform makes of it, relative to its place — where it
 *  starts (`x`, `y`, the lead) and how far it reaches (`width`, `height`). Its plain box when it is
 *  not transformed. (The kernel's footprint_of, for the JavaScript that arranges.) */
export function footprintOf(h) {
    const w = read(h, "width"), ht = read(h, "height");
    const k = read(h, "scale"), sx = read(h, "scaleX"), sy = read(h, "scaleY");
    const r = read(h, "rotation"), kx = read(h, "skewX"), ky = read(h, "skewY");
    if (k === 1 && sx === 1 && sy === 1 && r === 0 && kx === 0 && ky === 0)
        return { x: 0, y: 0, width: w, height: ht };
    const m = fromParts({ scale: k, scaleX: sx, scaleY: sy, rotation: r, skewX: kx, skewY: ky, pivotX: read(h, "pivotX"), pivotY: read(h, "pivotY") });
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [px, py] of [[0, 0], [w, 0], [0, ht], [w, ht]]) {
        const fx = m[0] * px + m[2] * py + m[4], fy = m[1] * px + m[3] * py + m[5];
        if (fx < minX)
            minX = fx;
        if (fx > maxX)
            maxX = fx;
        if (fy < minY)
            minY = fy;
        if (fy > maxY)
            maxY = fy;
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
/** What `h` holds along `size`, with nothing in it giving way: the run its layout reported (a run
 *  that sizes a child), else its visible children's furthest edge — a child sized from it left out,
 *  one placed from it counted at its size — plus its padding on both sides. */
export function contentOf(h, size) {
    const pad = read(h, size === "width" ? "$insetX" : "$insetY");
    const reported = reportedLength(h, size);
    if (typeof reported === "number")
        return reported + pad;
    // (its arrangement has none — chosen by the size it is given — and a rule read it to size it:
    // refused, contained; the drawn extent is answered: main's view.ts $extentOf)
    if (reported === null && isTracking()) {
        const m = layoutMember(h);
        if (m >= 0)
            refuseNoContentLength(h, m, size, "here its content " + size + " was read to size it");
    }
    readKids(h);
    const axis = size === "width" ? "x" : "y";
    // (its layout centers or ends them on this axis, within the size this may be read to make)
    const m = layoutMember(h), across = m >= 0 && alignsAcross(m, axis);
    const scrolled = parentOf[h] < 0 || read(h, "scrolls") !== "none";
    let max = 0;
    for (const c of kids[h]) {
        const t = tmplOf[c];
        // (one that ignores this view's scroll stands in its frame: it adds nothing to scroll through)
        if (scrolled && read(c, "ignoreScroll") === true)
            continue;
        // (a view painting in another's frame is no part of this one's content: the kernel's measure too)
        if (t === undefined || t.cls.family !== "view" || read(c, "visible") === false || read(c, "ignoreClip") === true || paintsElsewhere(c))
            continue;
        // a size taken from this view's is its own output, never counted (the kernel's percent_owned)
        if (!slotTaken(c, size) && fromParentHeard(c, size))
            continue;
        // (a place taken from this view's counts the child at its size, and so does one its layout aligns in
        // it; one its layout took is a place)
        const placed = (across && placesAcross(c, axis)) || (!slotTaken(c, axis) && fromParentHeard(c, axis));
        // (a child being dragged counts where it was picked up: extent.ts holdHome)
        const home = homeOf(c);
        const f = footprintOf(c);
        const end = home !== undefined ? home[axis] + home[size] : (placed ? 0 : read(c, axis) + f[axis]) + f[size];
        if (end > max)
            max = end;
    }
    return max + pad;
}
// ── host writes shared by several attributes ─────────────────────────────────────────────────
/** Where a view's position starts in its parent's box: the parent's padding on that side (a view
 *  is placed in its parent's CONTENT box). */
const SIDES = new WeakMap();
/** Can a view of `t` have padding (its class's default, written, by a rule or a State; a template
 *  that is not a view's answers yes)? */
function mayPad(t) {
    if (t === undefined)
        return true;
    const def = t.cls.attrs.padding?.def;
    return (def != null && def !== 0) || maySet(t, "padding");
}
function lead(h, side) {
    // (a view that paints in another's frame is placed in that view's coordinates: its inset)
    const p = PAINTS_IN[h] ?? parentOf[h];
    if (p < 0)
        return 0;
    // (one whose template never pads, and no script has written it: none)
    if (!mayPad(tmplOf[p]) && !(SIDE_VALUES[p] != null && "padding" in SIDE_VALUES[p]))
        return 0;
    const pad = value(p, "padding");
    if (pad == null || pad === 0)
        return 0;
    // (one padding is placed under by every child, each move: its sides worked out once)
    let s = typeof pad === "object" ? SIDES.get(pad) : undefined;
    if (s === undefined) {
        s = insetSides(pad);
        if (typeof pad === "object")
            SIDES.set(pad, s);
    }
    return side === "left" ? s[3] : s[0];
}
/** A view with a `matchKey` is known by it from its build, shown or not (a flight asks for the view
 *  with a key inside a page in the same step that shows it: engine/match.ts). */
function bindMatchKey(h) {
    const t = tmplOf[h];
    if (!t.written.has("matchKey") && !t.rules.some((r) => r.attr === "matchKey"))
        return;
    addInternalRule(h, () => { read(h, "matchKey"); untracked(() => noteMatchKey(h)); });
}
/** A view the program gives a scroll behavior has it from its build (what it changes in the model,
 *  `ignoreScroll`, holds before any renderer shows it); its put installs it again as it is shown. */
function bindScrollBehavior(h) {
    const t = tmplOf[h];
    // (one a `{ }` computes is installed by its put as the value lands)
    if (t.written.has("scrollBehavior") && !t.rules.some((r) => r.attr === "scrollBehavior"))
        applyScrollBehavior(h);
}
// ── scrollSnap ───────────────────────────────────────────────────────────────────────────────
/** The resting points of a snapping scroller, in its scroll offsets. */
function snapPoints(h) {
    const sc = read(h, "scrolls"), mode = read(h, "scrollSnap");
    const axis = (horizontal) => {
        if (!(sc === "both" || sc === (horizontal ? "x" : "y")))
            return null;
        const room = Number(read(h, horizontal ? "width" : "height")) || 0;
        const extent = Number(read(h, horizontal ? "contentWidth" : "contentHeight")) || 0;
        const max = Math.max(0, extent - room);
        const out = [];
        if (mode === "page") {
            if (room > 0)
                for (let p = 0; p < max; p += room)
                    out.push(p);
            out.push(max);
        }
        else
            for (const c of kids[h]) {
                if (c < 0 || tmplOf[c]?.cls.family !== "view" || read(c, "visible") === false || read(c, "ignoreLayout") === true)
                    continue;
                const start = Number(read(c, horizontal ? "x" : "y")) || 0;
                // a center is in the pane's scroll coordinates, which begin outside the leading padding
                const p = mode === "centers" ? lead(c, horizontal ? "left" : "top") + start + (Number(read(c, horizontal ? "width" : "height")) || 0) / 2 - room / 2 : start;
                out.push(Math.max(0, Math.min(p, max)));
            }
        return [...new Set(out)].sort((a, b) => a - b);
    };
    return { x: axis(true), y: axis(false) };
}
/** `scrollSnap` set: its resting points kept live and handed to the surface. */
const SNAP_RULE = new Map();
forgetIn(SNAP_RULE);
function armSnap(h) {
    if (value(h, "scrollSnap") === "none") {
        const id = SNAP_RULE.get(h);
        if (id !== undefined) {
            retireRule(id);
            SNAP_RULE.delete(h);
        }
        if (shown(h))
            RD.setScrollSnap?.(h, null, null);
        return;
    }
    if (SNAP_RULE.has(h))
        return;
    SNAP_RULE.set(h, addInternalRule(h, () => {
        const p = snapPoints(h);
        untracked(() => { if (shown(h))
            RD.setScrollSnap?.(h, p.x, p.y); });
    }));
}
function putX(h) { if (shown(h))
    RD.setX(h, num(h, "x") + lead(h, "left")); }
function putY(h) { if (shown(h))
    RD.setY(h, num(h, "y") + lead(h, "top")); }
/** The nine attributes of the 2D transform, and the three that lift a view out of its plane,
 *  compose into one transform at the host. */
const TRANSFORM = ["scale", "scaleX", "scaleY", "rotation", "pivotX", "pivotY", "skewX", "skewY", "rotateX", "rotateY", "translateZ", "backface"];
function putTransform(h) {
    if (!shown(h))
        return;
    const px = num(h, "pivotX"), py = num(h, "pivotY");
    const k = num(h, "scale", 1), r = num(h, "rotation");
    if (RD.setTransform === undefined) {
        RD.setScale(h, k, px, py);
        RD.setRotation?.(h, r, px, py);
        return;
    }
    RD.setTransform(h, fromParts({ scale: k, scaleX: num(h, "scaleX", 1), scaleY: num(h, "scaleY", 1), rotation: r,
        skewX: num(h, "skewX"), skewY: num(h, "skewY"), pivotX: px, pivotY: py }), px, py);
    // out of its plane: its own turn, seen through its parent's eye about the parent's middle
    if (RD.setTransform3D === undefined)
        return;
    const rx = num(h, "rotateX"), ry = num(h, "rotateY"), tz = num(h, "translateZ"), p = parentOf[h];
    RD.setTransform3D(h, rx === 0 && ry === 0 && tz === 0 ? null : {
        rotateX: rx, rotateY: ry, translateZ: tz, backfaceHidden: value(h, "backface") === "hidden",
        perspective: p >= 0 ? num(p, "perspective") : 0, originX: p >= 0 ? num(p, "width") / 2 : 0, originY: p >= 0 ? num(p, "height") / 2 : 0,
    });
}
/** A list of filters, or null for none. */
function filters(h, name) {
    const v = value(h, name);
    const l = v == null ? [] : filterList(v);
    return l.length === 0 ? null : l;
}
const xform = { kind: "number", put: putTransform };
/** `minScale`/`maxScale` hold a view's scale however it is written — directly, by a rule, or as a
 *  bound moves (main's write-path hold): the scale outside them is written back at the bound. */
function heldScale(h) {
    const k = num(h, "scale"), lo = value(h, "minScale"), hi = value(h, "maxScale");
    if (typeof hi === "number" && k > hi)
        return hi;
    if (typeof lo === "number" && k < lo)
        return lo;
    return null;
}
/** A bound moved: the scale's own rule runs again (its value may now come closer), else the value
 *  is held anew. */
const reholdScale = (h) => {
    const own = ruleComputing(h, "scale");
    if (own >= 0) {
        kernel().run(own);
        return;
    }
    const held = heldScale(h);
    if (held !== null)
        write(h, "scale", held);
};
/** `$wantVisible` was given: by an assignment, a formula or a State. */
function wished(h) {
    if (tmplOf[h].goes === true) {
        // (a view waiting to be built — buildWhenShown — has no rule below yet, and being shown is what
        // builds it: its wish is its `visible`, and it has nothing to go with)
        if (waitingToBuild(h)) {
            const on = value(h, "$wantVisible") !== false;
            if (on !== (value(h, "visible", false) !== false))
                write(h, "visible", on);
            return;
        }
        // (assigned as a settle closes too, in onReady or an afterSettle: what a formula landed is the settle's)
        if (LANDING.depth === 0) {
            if (WISHED.size === 0)
                afterSettle(() => WISHED.clear());
            WISHED.add(h);
        }
        // (a layout that has the slot holds the rule below: the wish is written, as an assignment to a
        // view of no exit is, and stands until the layout runs again)
        if (slotTaken(h, "visible")) {
            const on = value(h, "$wantVisible") !== false;
            if (on)
                write(h, "visible", true);
            else if (!shouldHold(h) && value(h, "exiting", false) !== true)
                write(h, "visible", false);
        }
    }
    wantVisible(h);
}
/** A view that names an exit animation has what its `visible` is given moved to `$wantVisible`
 *  (engine/lower.ts): `visible` follows it, or `exiting` while the view goes. Here and not in
 *  engine/exit.ts, which a program with no animations is built without: it may still name an exit
 *  (`exitAnimation = null`), and must still hide. */
function bindGoing(h) {
    if (tmplOf[h].goes !== true)
        return;
    wantVisible(h); // (what it starts as: the first turn is one from this)
    watchGoing(h, "$wantVisible", () => [h]);
    // (it yields to a layout that hides its child: place()'s `vis`)
    addClassRule(h, "visible", (v) => read(v, "$wantVisible") !== false || read(v, "exiting") === true);
}
export const View = defineClass("View", Node, {
    family: "view",
    attrs: {
        // ── geometry: placed in the parent's content box, sized, padded ──────────────────────────
        x: { def: 0, kind: "number", put: putX },
        y: { def: 0, kind: "number", put: putY },
        // (a size below zero is noted: one taken from a parent with none to give is said — negative-size.ts)
        // the names a program exposes to its host (islands.md): a literal list the host reads through
        // `exposed(name)` — every view's, as main's
        exposes: { def: Object.freeze([]), kind: "value" },
        width: { def: 0, kind: "number", put: (h) => { const w = num(h, "width"); if (w < 0)
                noteNegative(h); if (shown(h))
                RD.setWidth(h, w); } },
        height: { def: 0, kind: "number", put: (h) => { const v = num(h, "height"); if (v < 0)
                noteNegative(h); if (shown(h))
                RD.setHeight(h, v); } },
        // a number or four sides; its axis totals are the block cells the kernel's extents read
        padding: { def: 0, kind: "value", alsoSets: (v) => {
                const [t, r, b, l] = v == null ? [0, 0, 0, 0] : insetSides(v);
                return { $insetX: l + r, $insetY: t + b };
            }, put: (h) => {
                const p = value(h, "padding");
                const [t, r, b, l] = p == null ? [0, 0, 0, 0] : insetSides(p);
                if (shown(h))
                    RD.setPadding?.(h, [t, r, b, l]);
                syncPaddedRange(h);
                // its children are placed from the new content origin
                for (const k of kids[h])
                    if (k >= 0) {
                        putX(k);
                        putY(k);
                    }
            } },
        $insetX: { def: 0, kind: "number" },
        // where its EXTENSION is (the kernel's transform, scroll and visibility fields: engine/values.ts)
        $xbase: { def: 0, kind: "number" },
        $insetY: { def: 0, kind: "number" },
        minWidth: { def: 0, kind: "number" },
        maxWidth: { def: 0, kind: "number" },
        minHeight: { def: 0, kind: "number" },
        maxHeight: { def: 0, kind: "number" },
        // where `center` puts this view's middle: unset, the middle of its box
        // (read tracked: a place computed from it follows the size it halves)
        centerX: { def: null, kind: "value", derive: (h) => read(h, "width") / 2 },
        centerY: { def: null, kind: "value", derive: (h) => read(h, "height") / 2 },
        // ── box paint ─────────────────────────────────────────────────────────────────────────────
        // (an equal value a `{ }` builds afresh is no change: main's structural equalities, value.ts)
        fill: { def: null, kind: "value", color: true, equal: (a, b) => fillEqual(a, b), put: (h) => { if (shown(h))
                RD.setFill(h, (value(h, "fill") ?? null)); } },
        cornerRadius: { def: 0, kind: "value", put: (h) => { if (shown(h))
                RD.setCornerRadius(h, (value(h, "cornerRadius") ?? 0)); } },
        // (an equal list a `{ }` builds afresh is no change, and no repaint: main's strokeEqual)
        stroke: { def: null, kind: "value", equal: (a, b) => strokeEqual(a, b), put: (h) => { if (shown(h))
                RD.setStroke(h, (value(h, "stroke") ?? null)); } },
        shadow: { def: null, kind: "value", equal: (a, b) => shadowEqual(a, b), put: (h) => { if (shown(h))
                RD.setShadow(h, (value(h, "shadow") ?? null)); } },
        opacity: { def: 1, kind: "number", put: (h) => { if (shown(h))
                RD.setOpacity(h, num(h, "opacity", 1)); } },
        blendMode: { def: "normal", kind: "value", put: (h) => { if (shown(h))
                RD.setBlend?.(h, String(value(h, "blendMode"))); } },
        imageRendering: { def: "smooth", kind: "value", put: (h) => { if (shown(h))
                RD.setScaling?.(h, String(value(h, "imageRendering"))); } },
        backdrop: { def: null, kind: "value", equal: (a, b) => backdropEqual(a, b), put: (h) => { if (shown(h))
                RD.setBackdrop?.(h, filters(h, "backdrop")); } },
        visualFilter: { def: null, kind: "value", equal: (a, b) => filtersEqual(a, b), put: (h) => { if (shown(h))
                RD.setFilter?.(h, filters(h, "visualFilter")); } },
        mask: { def: null, kind: "value", put: putMask },
        // ── transform ─────────────────────────────────────────────────────────────────────────────
        scale: { def: 1, kind: "number", put: (h) => { const held = heldScale(h); if (held !== null) {
                write(h, "scale", held);
                return;
            } putTransform(h); } },
        scaleX: { def: 1, ...xform },
        scaleY: { def: 1, ...xform },
        rotation: { def: 0, ...xform },
        pivotX: { def: 0, ...xform },
        pivotY: { def: 0, ...xform },
        skewX: { def: 0, ...xform },
        skewY: { def: 0, ...xform },
        rotateX: { def: 0, ...xform },
        rotateY: { def: 0, ...xform },
        translateZ: { def: 0, ...xform },
        backface: { def: "visible", kind: "value", put: putTransform },
        minScale: { def: null, kind: "number", nullable: true, put: reholdScale },
        maxScale: { def: null, kind: "number", nullable: true, put: reholdScale },
        // the eye: a change re-projects every child out of its plane
        perspective: { def: 0, kind: "number", put: (h) => {
                if (shown(h))
                    RD.setPerspective?.(h, num(h, "perspective"));
                for (const k of kids[h])
                    if (k >= 0)
                        putTransform(k);
            } },
        // ── visibility and clipping ───────────────────────────────────────────────────────────────
        // (shown, a hidden view's subtree that waited for its surfaces gets them: build.ts realize)
        // (shown again, the scroll offsets its scrollers were asked for while hidden are put back)
        visible: { def: true, kind: "boolean", wish: "$wantVisible", put: (h) => {
                const on = value(h, "visible") !== false;
                // shown again, a view that enters plays its entrance (engine/exit.ts)
                if (value(h, "enterAnimation", false) != null || value(h, "exitAnimation", false) != null)
                    visibleTurned(h, on);
                if (value(h, "outsidePress") !== "none" || value(h, "scrollBelow") !== "none")
                    overlayMoved(h);
                if (shown(h)) {
                    RD.setVisible(h, on);
                    if (on) {
                        RD.reassertScroll?.(h);
                        realizeUnder(h);
                    }
                }
                else if (on)
                    realizeWaiting(h);
            } },
        // ── coming and going (engine/exit.ts) ────────────────────────────────────────────────────
        // the view's own animations it enters and exits with, and whether it is going now
        enterAnimation: { def: null, kind: "value" },
        exitAnimation: { def: null, kind: "value" },
        // (going, it leaves the open overlays; wanted again, it is back among them: outside.ts)
        exiting: { def: false, kind: "boolean", readOnly: true, put: (h) => {
                if (value(h, "outsidePress") !== "none" || value(h, "scrollBelow") !== "none")
                    overlayMoved(h);
            } },
        // views that show one thing, and the flight between them (engine/match.ts); a copy flies,
        // leaving the view it flies from shown
        matchKey: { def: "", kind: "value" },
        matchCopy: { def: false, kind: "boolean" },
        // which devices' pinch a pinch handler takes: all, touch (two fingers), trackpad (its pinch)
        pinchDevices: { def: "all", kind: "value" },
        // how far a finger is pulling this pane past its top, while it is (0 otherwise)
        pullY: { def: 0, kind: "number", readOnly: true },
        // what it does while the pane around it scrolls: follows, ignores, stays at an edge, or changes
        // with the scroll (scroll-behavior.ts)
        scrollBehavior: { def: null, kind: "value", put: applyScrollBehavior },
        // a scroller's resting points: whole pages, its children's start edges, or the offsets that
        // put each child's center at the pane's center; a coast lands exactly on one
        scrollSnap: { def: "none", kind: "value", put: armSnap },
        // a single view's identity: a new value is a new view in its place (engine/identity.ts)
        identityKey: { def: null, kind: "value" },
        // where it is in the app, live: its box through the transforms and scrolls above it (a read
        // inside a rule follows each of them)
        rootRect: { def: Object.freeze({ x: 0, y: 0, width: 0, height: 0 }), kind: "value", readOnly: true, get: (h) => {
                const o = rootFrameOrigin(geo(h)), r = rootGeo(h), t = rootTransform(geo(h));
                return { x: o.x + r.scrollX, y: o.y + r.scrollY, width: (Number(read(h, "width")) || 0) * t.scale, height: (Number(read(h, "height")) || 0) * t.scale };
            } },
        // the condition a view that names an exit animation is shown by: lower.ts moves its `visible`
        // here, and `visible` stays true while it goes
        $wantVisible: { def: true, kind: "boolean", put: wished },
        // (made alone, what it holds built the first time it is shown: engine/build.ts — read at its make)
        buildWhenShown: { def: false, kind: "boolean" },
        clip: { def: null, kind: "value", put: (h) => {
                if (!shown(h))
                    return;
                const c = value(h, "clip");
                // (an App's box is its page: it clips to a path only)
                if (parentOf[h] >= 0)
                    RD.setBoxClip(h, c === true);
                RD.setClip(h, typeof c === "string" && c !== "" ? c : null);
            } },
        ignoreClip: { def: false, kind: "boolean", put: (h) => { if (shown(h))
                RD.setIgnoreClip?.(h, value(h, "ignoreClip") === true); } },
        // what the kernel's visibility rule computes for this view (kernel_vis_add)
        // being seen (engine/visibility.ts): armed by their first tracked read
        onScreen: { def: true, kind: "value", readOnly: true, get: onScreenOf },
        apparentScale: { def: 1, kind: "value", readOnly: true, get: apparentScaleOf },
        visibleRect: { def: Object.freeze({ x: 0, y: 0, width: 0, height: 0 }), kind: "value", readOnly: true, get: visibleRectOf },
        $visOn: { def: 0, kind: "number" },
        $visScale: { def: 1, kind: "number" },
        $visX: { def: 0, kind: "number" },
        $visY: { def: 0, kind: "number" },
        $visW: { def: 0, kind: "number" },
        $visH: { def: 0, kind: "number" },
        $visMode: { def: 0, kind: "number" },
        // ── scrolling ─────────────────────────────────────────────────────────────────────────────
        // the axes its overflow scrolls: the host's own scroller, whose offset and the user's scroll it
        // mirrors back (`scrollX`, `scrollY`, `userScrolling`); the kernel reads `$scrollsOn`
        scrolls: { def: "none", kind: "value", alsoSets: scrollsOn, put: (h) => { putScrolls(h); rewireInput(h); } },
        scrollX: { def: 0, kind: "number", readOnly: true },
        scrollY: { def: 0, kind: "number", readOnly: true },
        // where it starts, applied once, as a request (a pane not laid out yet holds it)
        // (the declared offset lands once the content it scrolls over is there — at the close of the
        // settle that showed it, not as the scroller is made, before its children)
        scrollStartX: { def: 0, kind: "number", put: (h) => { if (shown(h) && num(h, "scrollStartX") !== 0)
                afterSettle(() => { if (shown(h))
                    RD.scrollToX?.(h, num(h, "scrollStartX")); }); } },
        scrollStartY: { def: 0, kind: "number", put: (h) => { if (shown(h) && num(h, "scrollStartY") !== 0)
                afterSettle(() => { if (shown(h))
                    RD.scrollToY?.(h, num(h, "scrollStartY")); }); } },
        userScrolling: { def: false, kind: "boolean", readOnly: true },
        scrollAnchor: { def: "content", kind: "value" },
        hideScrollbars: { def: false, kind: "boolean", put: (h) => { if (shown(h))
                RD.setScrollbar?.(h, value(h, "hideScrollbars") !== true); } },
        ignoreScroll: { def: false, kind: "boolean", put: (h) => {
                if (!shown(h))
                    return;
                const on = value(h, "ignoreScroll") === true;
                RD.setIgnoreScroll?.(h, on);
                // a child of the App placed at its end (`y = end`), pinned to the window, is anchored at the
                // window's edge by the platform — it rides Safari's bars and a keyboard with no script (main's
                // $endAnchor, bind.ts)
                const p = parentOf[h];
                if (on && p >= 0 && parentOf[p] < 0)
                    for (const r of tmplOf[h].rules)
                        if (r.kind === "align" && r.align === "end" && (r.attr === "x" || r.attr === "y"))
                            RD.setEndAnchor?.(h, r.attr, true);
            } },
        $scrollsOn: { def: 0, kind: "number" },
        // ── taking part in a layout ───────────────────────────────────────────────────────────────
        // (its layout member, as a program reaches it: `this.layout`)
        // (a script may stop the arrangement — `layout = null` — as a use site may; a layout object is
        // the view's own `layout:` member, one strategy per view)
        layout: { def: null, kind: "value", get: (h) => { const m = layoutMember(h); return m < 0 ? null : objectOf(m); },
            set: (h, v) => {
                if (v === null || v === undefined) {
                    cancelLayout(h);
                    return;
                }
                const m = handleOf(v);
                if (m >= 0 && m === layoutMember(h))
                    return;
                const owner = m >= 0 ? parentOf[m] : -1;
                if (owner >= 0 && layoutMember(owner) === m)
                    throw new DeclareError(`${tmplOf[m].cls.name} already arranges a ${tmplOf[owner].cls.name} — one strategy per view`);
                throw new DeclareError(`${tmplOf[h].cls.name}.layout: a layout is set as the view's own \`layout:\` member — write null to stop it arranging`);
            } },
        ignoreLayout: { def: false, kind: "boolean" },
        flexes: { def: false, kind: "value" },
        shrinks: { def: false, kind: "boolean" },
        claim: { def: "both", kind: "value" },
        // where it paints when not in its parent: its element in that view's frame, its x/y there, hit
        // there; its parent arranges and measures without it
        paintsIn: { def: null, kind: "value", put: putPaintsIn },
        defaultPlacement: { def: "", kind: "value" },
        theme: { def: undefined, kind: "value", provided: true, set: themeSetter("theme") },
        // provided: a view that sets it gives it to everything below; with nothing above setting it,
        // the direction of the App's language
        direction: { def: "leftToRight", kind: "value", provided: true, derive: (h) => languageDirection(read(rootOf(h), "language")),
            put: (h) => { if (shown(h))
                RD.setDirection?.(h, cssDirection(value(h, "direction"))); } },
        // ── the pointer and focus ─────────────────────────────────────────────────────────────────
        cursor: { def: "", kind: "value", put: (h) => {
                if (!shown(h))
                    return;
                const c = cssCursor(value(h, "cursor"));
                RD.setCursor(h, c === "" && String(value(h, "link") ?? "") !== "" ? "pointer" : c);
            } },
        pointerEvents: { def: "", kind: "value", put: (h) => { if (shown(h))
                RD.setPointerEvents(h, String(value(h, "pointerEvents"))); } },
        hovered: { def: false, kind: "value", readOnly: true, get: hoveredOf },
        pressed: { def: false, kind: "value", readOnly: true, get: pressedOf },
        focused: { def: false, kind: "value", readOnly: true, get: focusedOf },
        containsFocus: { def: false, kind: "value", readOnly: true, get: containsFocusOf },
        focusable: { def: false, kind: "value" },
        restoresFocusTo: { def: null, kind: "value" },
        focusScope: { def: "none", kind: "value" },
        keyBindings: { def: undefined, kind: "value" },
        takesAllKeys: { def: false, kind: "value" },
        // an overlay's policies while it is open: the open overlays outside.ts walks for a press or a
        // scroll aimed past them
        outsidePress: { def: "none", kind: "value", put: overlayMoved },
        scrollBelow: { def: "none", kind: "value", put: overlayMoved },
        // (a tip makes its view hover-interactive while it has one: input.ts reports the pointer to the
        // Tooltips service)
        tooltipLabel: { def: "", kind: "value", put: rewireInput },
        // ── accessibility (the semantics service reads these) ─────────────────────────────────────
        // (a role is fixed for the view's life: accessibility.md §3.2 — said in a build with the layer)
        accessibilityRole: { def: "none", kind: "value", ...((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) ? { fixed: "is fixed for the view's life — it is set where the view is declared or created, never written afterwards. A view whose role would change is two views (or two classes, picked by classFor)." } : {}) },
        // what assistive technology is told: none of it in a build without the layer (accessibility = false)
        ...((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) ? {
            accessibilityLabel: { def: "", kind: "value", put: semanticsMarked },
            accessibilityHint: { def: "", kind: "value" },
            accessibilityHidden: { def: null, kind: "value", put: semanticsMarked },
            accessibilityError: { def: "", kind: "value" },
            accessibilityRequired: { def: false, kind: "boolean" },
            accessibilityLive: { def: "off", kind: "value" },
            accessibilityValue: { def: null, kind: "value" },
            accessibilityMin: { def: null, kind: "value" },
            accessibilityMax: { def: null, kind: "value" },
            accessibilityStep: { def: null, kind: "value" },
            accessibilityValueText: { def: "", kind: "value" },
            accessibilityChecked: { def: null, kind: "value" },
            accessibilityPressed: { def: null, kind: "value" },
            accessibilitySelected: { def: null, kind: "value" },
            accessibilityActiveItem: { def: null, kind: "value" },
            accessibilitySort: { def: "none", kind: "value" },
            accessibilityCurrent: { def: "none", kind: "value" },
            accessibilityMultiselectable: { def: false, kind: "boolean" },
            accessibilityLevel: { def: null, kind: "value" },
            accessibilityExpanded: { def: null, kind: "value" },
            accessibilityPosInSet: { def: null, kind: "value" },
            accessibilitySetSize: { def: null, kind: "value" },
        } : {}),
        // ── navigation ────────────────────────────────────────────────────────────────────────────
        anchor: { def: "", kind: "value" },
        // the view is a link to this reference: "#name" in the program, anything else out (followed on
        // a click: engine/input.ts); the surface makes it a real one where it can (an anchor: copy,
        // open in a new tab), named by what it says to a screen reader, else its label
        link: { def: "", kind: "value", put: (h) => {
                if (!shown(h))
                    return;
                // (a link takes the pointer as a handler does: given or taken away, the input follows)
                rewireInput(h);
                const link = String(value(h, "link") ?? "");
                // (what it says to a screen reader: none of it in a build without the layer)
                const said = (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) ? String(value(h, "accessibilityLabel") ?? "") : "";
                const named = said || String(value(h, "label") ?? "");
                RD.setLink?.(h, link, named);
                // (a link given after the view was shown makes it one to read: the annotator takes it then,
                // and names its <a> by the text it holds)
                semanticsMarked(h);
                if (String(value(h, "cursor") ?? "") === "")
                    RD.setCursor(h, link !== "" ? "pointer" : "");
            } },
        replace: { def: false, kind: "boolean" },
        shows: { def: "", kind: "value" },
        // ── what the program reads about this view (computed, never stored) ───────────────────────
        contentWidth: { def: 0, kind: "value", readOnly: true, get: (h) => { noteContentRead(h, "width"); return contentOf(h, "width"); } },
        contentHeight: { def: 0, kind: "value", readOnly: true, get: (h) => { noteContentRead(h, "height"); return contentOf(h, "height"); } },
        // its children that are views, in order (tracked: a list's rows arriving read again)
        childViews: { def: Object.freeze([]), kind: "value", readOnly: true, get: (h) => readKids(h).filter((k) => k >= 0 && tmplOf[k]?.cls.family === "view").map(objectOf) },
        virtualized: { def: false, kind: "value", readOnly: true, get: (h) => isVirtualized(h) },
        rowIndex: { def: -1, kind: "value", readOnly: true, get: rowIndexOf },
        firstVisibleRow: { def: -1, kind: "value", readOnly: true, get: (h) => visibleRows(h)[0] },
        lastVisibleRow: { def: -1, kind: "value", readOnly: true, get: (h) => visibleRows(h)[1] },
    },
    methods: {
        // the focus service tells a view it gained or lost focus: nothing to do here (a native field's
        // element follows its view's focus itself: native-text.ts)
        $focusChanged: (() => { }),
        footprint: footprintOf,
        contentBox: contentBox,
        // its transformed box in its parent's coordinates
        bounds: ((h) => { const f = footprintOf(h); return { x: num(h, "x") + f.x, y: num(h, "y") + f.y, width: f.width, height: f.height }; }),
        // the views Tab reaches in it by default: its visible children, in order
        tabDefault: ((h) => kids[h].filter((k) => k >= 0 && tmplOf[k]?.cls.family === "view" && value(k, "visible") !== false).map(objectOf)),
        // root-space geometry: the hit walk's own math (interaction.ts), scroll-aware
        viewAt: ((h, x, y, except = null) => { const r = objectOf(rootOf(h)); return hitAt(r, x - r.scrollX, y - r.scrollY, false, except); }),
        containsPoint: ((h, x, y) => boxContains(geo(h), x, y)),
        rootBounds: ((h) => { const b = rootFrameBox(geo(h)), r = rootGeo(h); return { x: b.x + r.scrollX, y: b.y + r.scrollY, width: b.width, height: b.height }; }),
        rootTransform: ((h) => { const t = rootTransform(geo(h)), r = rootGeo(h); return { x: t.tx + r.scrollX, y: t.ty + r.scrollY, scale: t.scale, rotation: t.rotation }; }),
        transformTo: ((h, other) => transformBetween(geo(h), other)),
        // the resting points its scrollSnap gives, per axis (null: it does not scroll that way)
        $snapPoints: ((h) => snapPoints(h)),
        // the one other view on screen with its matchKey, and the view inside it with a key
        counterpart: ((h) => counterpart(h)),
        matched: ((h, key) => matched(h, key)),
        rootOrigin: ((h) => { const o = rootFrameOrigin(geo(h)), r = rootGeo(h); return { x: o.x + r.scrollX, y: o.y + r.scrollY }; }),
        // scrolling, asked: the person's own scroll first (a request made while they scroll waits for its end)
        scrollTo: ((h, y, glide) => scrollTo(h, y, glide)),
        scrollToX: ((h, x, glide) => scrollToX(h, x, glide)),
        scrollBy: ((h, dx, dy, glide) => { if (dy !== 0)
            scrollTo(h, num(h, "scrollY") + dy, glide); if (dx !== 0)
            scrollToX(h, num(h, "scrollX") + dx, glide); }),
        scrollIntoView: ((h, align, smooth, inset) => {
            if (value(h, "userScrolling") === true || anyScrolling(h)) {
                afterUserScroll(h, () => RD.scrollIntoView?.(h, align, smooth, inset));
                return;
            }
            if (shown(h))
                RD.scrollIntoView?.(h, align, smooth, inset);
        }),
        // A LIST'S RECORDS, by record and by index (engine/list-facts.ts): a record's row, and a record
        // brought into view whether its row is built or not. Asked from a handler, after the writes the
        // handler made have settled (insert a record, then show it); during the person's own scroll,
        // after it ends, as scrollIntoView
        scrollRowIntoView: ((h, index, align, smooth, inset) => {
            afterWrites(() => showRow(h, Number(index), align ?? "nearest", smooth === true, Number(inset ?? 0) || 0));
        }),
        scrollItemIntoView: ((h, item, align, smooth, inset) => {
            afterWrites(() => showItem(h, item, align ?? "nearest", smooth === true, Number(inset ?? 0) || 0));
        }),
        rowOfItem: ((h, item) => rowOfItem(h, item)),
        rowOfView: ((h, v) => { const x = v == null ? -1 : handleOf(v); return x < 0 ? -1 : rowOfView(h, x); }),
        // a view made in it now, of a class by name, its props written as script would
        createView: ((h, tag, props) => createView(h, tag, props, true)),
        // to the top of its parent's children (painted last), or just beneath `below`
        raise: ((h, below) => raiseChild(h, below == null ? -1 : handleOf(below))),
        // the base of every view's onKeyDown: the focus service's default (arrows in a focusScope = stop…)
        onKeyDown: ((h, e) => keyDefaulted(objectOf(h), e)),
        // what it is to assistive technology and the focus service by what it holds (a text field)
        $leafRole: ((h) => LEAF_ROLE?.(h)),
    },
    // a view with children, sized by them on each axis the program leaves alone (the kernel's)
    rules: [bindAutoExtent, bindLayout, bindDraw, bindAnchor, bindGoing, bindIdentity, bindScrollBehavior, bindMatchKey],
});
// What moves, sizes, shows, transforms or clips a view: each host write of it tells the hit walk its
// reach is stale (engine/reach.ts markReach) — so `hovered` follows a view moving, scrolling or
// arriving under a resting pointer, and a press finds views where they are now (main's afterPush).
// The scroll offsets, which the host writes, mark it in values.ts write.
for (const n of ["x", "y", "width", "height", "visible", "padding", "scale", "scaleX", "scaleY", "rotation", "skewX", "skewY",
    "pivotX", "pivotY", "rotateX", "rotateY", "translateZ", "scrolls", "clip", "ignoreClip", "ignoreScroll", "paintsIn", "pointerEvents", "link", "tooltipLabel"]) {
    const spec = View.attrs[n], put = spec?.put;
    if (put !== undefined)
        spec.put = (h) => { markReach(h); put(h); };
}
/** The fields the kernel reads on every view (kernel_view_layout). Every view's block starts with
 *  the CORE ones, then the padding totals its extents read and where its EXTENSION is; the rest —
 *  transform, scroll and visibility — are its extension (engine/values.ts): a block of their own,
 *  or its template's one shared block while it holds no values of its own there. */
const CORE_FIELDS = ["x", "y", "width", "height", "visible", "ignoreClip"];
const EXT_FIELDS = ["scale", "scaleX", "scaleY", "rotation", "skewX", "skewY", "pivotX", "pivotY",
    "scrollX", "scrollY", "ignoreScroll", "$scrollsOn", "rotateX", "rotateY", "translateZ", "$visOn", "$visScale", "$visX", "$visY", "$visW", "$visH", "$visMode"];
const FIXED = [...CORE_FIELDS, "$insetX", "$insetY", "$xbase"];
setViewFixed(FIXED, EXT_FIELDS);
const geo = (h) => objectOf(h);
const rootGeo = (h) => geo(rootOf(h));
/** What waits for the person's scroll of a view to end (a request made while they scroll). */
const AFTER_SCROLL = new Map();
function afterUserScroll(h, f) { AFTER_SCROLL.set(h, f); }
const anyScrolling = (h) => { for (let x = parentOf[h]; x >= 0; x = parentOf[x])
    if (value(x, "userScrolling") === true)
        return true; return false; };
/** Now, or — writes still to settle — once they have. */
function afterWrites(f) { if (settlePending() || isSettling())
    afterSettle(f);
else
    f(); }
/** The record at `index` of `h`'s list into view (scrollRowIntoView). */
function showRow(h, index, align, smooth, inset) {
    if (!alive(h))
        return;
    if (value(h, "userScrolling") === true || anyScrolling(h)) {
        afterUserScroll(h, () => showRow(h, index, align, smooth, inset));
        return;
    }
    // (a windowed list scrolls its scroller to the place — a request a hidden one holds until shown, as
    // scrollTo's is; a list built in full reveals the row, which must be on the page)
    scrollRowNow(h, index, align, smooth, inset, (row) => { if (shown(row))
        RD.scrollIntoView?.(row, align, smooth, inset); });
}
/** `item` of `h`'s lists into view (scrollItemIntoView). */
function showItem(h, item, align, smooth, inset) {
    if (!alive(h))
        return;
    if (value(h, "userScrolling") === true || anyScrolling(h)) {
        afterUserScroll(h, () => showItem(h, item, align, smooth, inset));
        return;
    }
    scrollItemNow(h, item, align, smooth, inset, (row) => { if (shown(row))
        RD.scrollIntoView?.(row, align, smooth, inset); });
}
function scrollTo(h, y, glide) {
    if (value(h, "userScrolling") === true) {
        afterUserScroll(h, () => scrollTo(h, y, glide));
        return;
    }
    if (typeof y === "object") {
        if (y.x !== undefined)
            scrollToX(h, y.x, glide);
        if (y.y !== undefined)
            scrollTo(h, y.y, glide);
        return;
    }
    noteScrollRequest(h, y, glide !== undefined);
    if (Number.isFinite(y) && glide === undefined)
        write(h, "scrollY", y); // (a glide arrives through the mirror as it moves)
    if (shown(h))
        RD.scrollToY?.(h, y, glide);
    else
        HELD_SCROLL.set(h, { ...HELD_SCROLL.get(h), y });
}
function scrollToX(h, x, glide) {
    if (value(h, "userScrolling") === true) {
        afterUserScroll(h, () => scrollToX(h, x, glide));
        return;
    }
    if (Number.isFinite(x) && glide === undefined)
        write(h, "scrollX", x);
    if (shown(h))
        RD.scrollToX?.(h, x, glide);
    else
        HELD_SCROLL.set(h, { ...HELD_SCROLL.get(h), x });
}
/** A request made before the view was shown: made when it is. */
const HELD_SCROLL = new Map();
// a scroll anchor's correction: straight to the surface (held, for a pane not shown yet)
provideScrollPut((h, y) => { if (shown(h))
    RD.scrollToY?.(h, y);
else
    HELD_SCROLL.set(h, { ...HELD_SCROLL.get(h), y }); });
whenShown((h) => {
    const held = HELD_SCROLL.get(h);
    if (held === undefined)
        return;
    HELD_SCROLL.delete(h);
    if (held.y !== undefined)
        RD.scrollToY?.(h, held.y);
    if (held.x !== undefined)
        RD.scrollToX?.(h, held.x);
});
forgetIn(AFTER_SCROLL, HELD_SCROLL);
/** The template a class name builds in a running program (engine/boot.ts provides it: View is
 *  loaded before the boot that runs programs, and imports none of it). */
let templateFor = null;
export function provideTemplateFor(f) { templateFor = f; }
/** The template a built-in or program class is made from, by its name (as createView makes one). */
export const templateNamed = (tag, root) => templateFor(tag, root, false);
/** `tag` made in `h` now, with `props` written: shown at once if `h` is. */
/** What a rich text's inline views are built through (engine/boot.ts: a tag's element lowered in
 *  the running program, and the program's classes as a tag reads them). */
let elementTemplate = null;
let tagClasses = null;
export function provideInlineSupport(t, c) { elementTemplate = t; tagClasses = c; }
export const tagClassesFor = (h) => tagClasses?.(rootOf(h)) ?? null;
/** An INLINE VIEW of `cls` in rich text `h`: the tag is its use site — its attributes join the
 *  class's attribute merge as the leaf-most layer, so `<Box width='120'/>` means `Box [ width = 120 ]`
 *  and a class body's rule on that slot never installs — and it wears the run's face (`provides`)
 *  from before its first rule runs. */
export function createInline(h, cls, attrs, provides) {
    const el = { tag: cls, name: null, attrs: [...attrs], decls: [], methods: [], children: [], pos: { line: 0, col: 0, offset: 0 } };
    const root = rootOf(h);
    const k = build(elementTemplate(el, root), h, root, (x) => { for (const [n, v] of Object.entries(provides))
        provide(x, n, v); });
    addChild(h, k);
    if (shown(h))
        realize(k, null);
    return k;
}
/** `named`: the program's own call, which may name only what it is found to use (engine/lower.ts mayMake);
 *  the runtime's (a rich text's lines) names what its class brought with it. */
export function createView(h, tag, props, named = false) {
    if (formulaRefuses("createView"))
        return null;
    // (among its parent's children and given its props before its `onInit`, which finds it as it was asked for)
    let wrong, o = {};
    const k = build(templateFor(tag, rootOf(h), named), h, rootOf(h), undefined, false, (k) => {
        addChild(h, k);
        o = objectOf(k);
        if (props == null)
            return;
        // (a name the class does not have would be set on the object and read by nothing: refused, naming it)
        wrong = Object.keys(props).find((n) => !(n in o));
        if (wrong !== undefined) {
            discard(k);
            return;
        }
        creatingProps(k, () => { for (const [n, v] of Object.entries(props))
            o[n] = v; });
    });
    if (wrong !== undefined)
        throw new DeclareError(`createView: ${tag} has no attribute '${wrong}'`);
    if (handleOf(o) !== k)
        return o; // (its own `onInit` took it down)
    // A role given here, not by the class, is the one contract the compiler could not see: checked
    // now, in the compiler's words (a11y-roles.ts), and reported: the view is made either way, as a
    // production build, which leaves the check out with the table, makes it
    if ((typeof __DECLARE_PRODUCTION__ === "undefined" || !__DECLARE_PRODUCTION__)
        && (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__)
        && props != null && typeof props.accessibilityRole === "string" && props.accessibilityRole !== "none") {
        const t = tmplOf[k], role = props.accessibilityRole;
        const gaps = contractGaps(role, (n) => n in props || t.written.has(n) || t.rules.some((r) => r.attr === n), (m) => typeof o[m] === "function");
        if (gaps.length > 0)
            console.error(`[Declare] createView: ${contractMessage(tag, role, gaps)}`);
    }
    // (drawing it is the engine's: what it reads of the view to do so is no read of the handler's)
    if (shown(h))
        outsideMethods(() => realize(k, null));
    return o;
}
/** A soft alpha mask: a gradient's alpha over the box, or a STENCIL view's painted alpha, placed by
 *  its own x/y inside this box (main's $applyMask). The renderer reads a stencil even while it is
 *  hidden: it is given its surface now and its drawing records; a masked view whose stencil is not
 *  shown yet (declared after it, or inside it) is pushed again when it is. */
const MASK_USERS = [];
const MASK_RETRY = new Set();
const MASK_OF = new Map();
forgetIn(MASK_RETRY, MASK_OF);
forgetAt(MASK_USERS);
function putMask(h) {
    if (!shown(h))
        return;
    const m = value(h, "mask");
    if (m !== MASK_OF.get(h)) {
        MASK_OF.set(h, m);
        MASK_RETRY.delete(h);
    }
    if (m == null) {
        RD.setMask?.(h, null);
        return;
    }
    if (isMaskGradient(m)) {
        RD.setMask?.(h, { kind: "gradient", gradient: m });
        return;
    }
    const k = handleOf(m);
    if (k < 0)
        return;
    (MASK_USERS[k] ??= new Set()).add(h);
    markStencil(k);
    if (!shown(k)) {
        realizeWaiting(k, true);
        if (!shown(k)) {
            // (a stencil not made yet — its own child, made after this view's first writes: once more at
            // the settle's close, when it waits to be shown and can be made for the mask)
            // (one more try for this mask, not one per settle: a stencil that cannot be made waits for its
            // own showing — whenShown below — or for the mask to change)
            if (!MASK_RETRY.has(h)) {
                MASK_RETRY.add(h);
                afterSettle(() => { if (alive(h))
                    putMask(h); });
            }
            return;
        }
        DEFERRAL.hiddenCame++;
        DEFERRAL.stencil++;
    }
    MASK_RETRY.delete(h);
    RD.setMask?.(h, { kind: "view", stencil: stencilOf(k) });
}
whenShown((k) => { const users = MASK_USERS[k]; if (users !== undefined)
    for (const u of users)
        if (alive(u) && value(u, "mask") === objectOf(k))
            putMask(u); });
/** A stencil as the renderer reads it (backend.ts MaskStencil). */
function stencilOf(k) {
    return {
        // (its handle: the renderer keeps its drawing and what it masks by it)
        stencilHandle: k,
        get $surface() { return (RD.objectOf?.(k) ?? null); },
        get x() { return num(k, "x"); }, get y() { return num(k, "y"); },
        get width() { return num(k, "width"); }, get height() { return num(k, "height"); },
        $positionLead: (axis) => lead(k, axis === "x" ? "left" : "top"),
    };
}
/** `paintsIn` changed: the element moves (to the host's frame, or home), and the parent arranges
 *  and measures without it (or with it again). */
function putPaintsIn(h) {
    const v = value(h, "paintsIn"), host = v == null ? -1 : handleOf(v);
    const away = host >= 0 && host !== parentOf[h] ? host : undefined;
    if (away !== undefined)
        GUESTS.add(h);
    else
        GUESTS.delete(h);
    const moved = PAINTS_IN[h] !== away;
    if (moved) {
        PAINTS_IN[h] = away;
        const p = parentOf[h];
        if (p >= 0) {
            kidsChanged(p);
            layoutKidsChanged(p);
        }
    }
    // (in front of its siblings, where it is raised or ignores the scroll, only while it is among them:
    // said before it leaves, and again once it is home)
    const lift = moved && shown(h) && liftsIn(parentOf[h]);
    if (lift && away !== undefined)
        RD.setOnTop?.(h, false);
    if (shown(h) && (away === undefined || shown(away)))
        RD.travelWith?.(h, away ?? -1);
    if (lift && inFront(h))
        RD.setOnTop?.(h, true);
    // its place is in its new frame's coordinates, under that frame's inset
    putX(h);
    putY(h);
}
/** The views painting in another's frame: one shown before its host travels when the host is. */
const GUESTS = new Set();
/** The views painting in `h` though declared elsewhere, in the order they arrived (the hit walk's
 *  `$paintGuests`: interaction.ts paints and hits them above `h`'s own children). */
export function paintGuestsOf(h) { const out = []; for (const g of GUESTS)
    if (PAINTS_IN[g] === h)
        out.push(g); return out; }
providePaintGuests(paintGuestsOf);
const NO_GUESTS = Object.freeze([]);
provideReachGuests((h) => (GUESTS.size === 0 ? NO_GUESTS : paintGuestsOf(h)));
// (either order: a host shown after its guests takes them in; a guest shown after its host — a focus
// ring first shown when the focus arrives — goes to it)
whenShown((h) => {
    for (const g of GUESTS)
        if (PAINTS_IN[g] === h && shown(g))
            RD.travelWith?.(g, h);
    const host = PAINTS_IN[h];
    if (host !== undefined && GUESTS.has(h) && shown(host))
        RD.travelWith?.(h, host);
});
forgetIn(GUESTS);
/** What a guest paints in when its host has gone: nothing, until it is sent elsewhere. (The host's
 *  handle is the next view's to take: kept, the guest would show in a view it was never given.) */
const NOWHERE_TO_PAINT = -2;
onForget((h) => { if (GUESTS.size > 0)
    for (const g of GUESTS)
        if (PAINTS_IN[g] === h)
            PAINTS_IN[g] = NOWHERE_TO_PAINT; });
/** A scroller's host side: each axis it scrolls mirrors the host's offset into the view, and the
 *  user's scroll, start to finish, into `userScrolling` (a write from outside a settle starts one). */
/** What `scrolls` sets beside itself: the flag the kernel reads. */
export function scrollsOn(v) { return { $scrollsOn: v !== "none" && v != null ? 1 : 0 }; }
/** The person's scroll of `h` started or ended (a pane's, or the page's for the App): `userScrolling`,
 *  a request waiting for content let go, and what waited for the scroll to end. */
export function userScrolled(h, a) {
    write(h, "userScrolling", a);
    // (while a person scrolls under a resting pointer, hover holds — the platforms' rule, main's: the
    // hit walk is not run each frame the content moves under it)
    noteUserScroll(objectOf(h), a);
    if (a)
        dropWaitingScroll(h);
    if (!a) {
        const f = AFTER_SCROLL.get(h);
        if (f !== undefined) {
            AFTER_SCROLL.delete(h);
            f();
        }
    }
}
/** A PADDED SCROLLER'S RANGE, for a renderer that cannot derive it (backend.ts setContentExtent —
 *  the DOM, whose absolutely placed children leave the end inset out of the browser's scrollable
 *  overflow): the view's own content extent, insets included, handed over while it both scrolls
 *  and has padding. One rule per such view, none for any other. (A windowed list hands its own:
 *  window.ts.) */
const PADDED_RANGE = new Map();
forgetIn(PADDED_RANGE);
function syncPaddedRange(h) {
    if (!shown(h) || RD.setContentExtent === undefined || isVirtualized(h))
        return;
    const pad = value(h, "padding");
    const [t, r, b, l] = pad == null ? [0, 0, 0, 0] : insetSides(pad);
    const want = value(h, "scrolls") !== "none" && (t !== 0 || r !== 0 || b !== 0 || l !== 0) && parentOf[h] >= 0;
    const id = PADDED_RANGE.get(h);
    if (want && id === undefined) {
        PADDED_RANGE.set(h, addInternalRule(h, () => {
            const w = Number(read(h, "contentWidth")) || 0, hh = Number(read(h, "contentHeight")) || 0;
            untracked(() => { if (shown(h))
                RD.setContentExtent?.(h, w, hh); });
        }));
    }
    else if (!want && id !== undefined) {
        retireRule(id);
        PADDED_RANGE.delete(h);
        RD.setContentExtent?.(h, null, null);
    }
}
/** What a scrolling pane's browser-drawn bar stands on, kept as it changes: the nearest solid
 *  color painted at or behind it, so a bar on a dark panel is light though the pane has no fill of its
 *  own. One rule a pane that scrolls. */
const GROUND = new Map();
forgetIn(GROUND);
/** The solid color `h` paints itself in, its alpha dropped, or null (tracked). */
function solidOf(h) {
    const f = tmplOf[h].cls.family === "view" ? read(h, "fill") : null;
    // (a color with alpha is held above the opaque ones, its alpha last: value.ts colorWithAlpha)
    if (typeof f !== "number" || (f >= 0x100000000 && f % 0x100 < 0x80))
        return null;
    return f < 0x100000000 ? f : Math.floor((f - 0x100000000) / 0x100);
}
/** The solid color a view written before `c` in `p` paints all of it on: a sheet's panel is behind its
 *  body so. (Under a layout nothing is: it sets its views side by side.) */
function behind(c, p) {
    if (layoutMember(p) >= 0)
        return null;
    const n = (h, a) => Number(read(h, a)) || 0;
    let ground = null;
    for (const k of kids[p]) {
        if (k === c)
            break;
        if (tmplOf[k]?.cls.family !== "view" || paintsElsewhere(k))
            continue;
        const f = solidOf(k);
        if (f !== null && read(k, "visible") !== false && n(k, "opacity") >= 0.5
            && n(k, "x") <= n(c, "x") && n(k, "y") <= n(c, "y")
            && n(k, "x") + n(k, "width") >= n(c, "x") + n(c, "width") && n(k, "y") + n(k, "height") >= n(c, "y") + n(c, "height"))
            ground = f;
    }
    return ground;
}
function syncScrollGround(h, on) {
    const id = GROUND.get(h);
    if (on && id === undefined) {
        GROUND.set(h, addInternalRule(h, () => {
            let ground = solidOf(h);
            for (let c = h, p = parentOf[h]; ground === null && p >= 0; c = p, p = parentOf[p])
                ground = behind(c, p) ?? solidOf(p);
            untracked(() => { if (shown(h))
                RD.setScrollGround?.(h, ground); });
        }, true, "scroll bar's ground"));
    }
    else if (!on && id !== undefined) {
        retireRule(id);
        GROUND.delete(h);
    }
}
export function putScrolls(h) {
    if (!shown(h))
        return;
    const ax = String(value(h, "scrolls") ?? "none");
    const scrolling = (a) => userScrolled(h, a);
    RD.setScroll?.(h, ax === "y" || ax === "both", (y) => write(h, "scrollY", y), scrolling);
    if (ax === "y" || ax === "both")
        installScrollAnchor(h);
    RD.setScrollX?.(h, ax === "x" || ax === "both", (x) => write(h, "scrollX", x), scrolling);
    syncPaddedRange(h);
    syncScrollGround(h, ax !== "none");
    // how far a finger pulls it past its top, while it does (`pullY`): a scroll that reveals a refresh
    RD.setPull?.(h, ax === "y" || ax === "both" ? (d) => write(h, "pullY", d) : null);
}
/** WHAT A VIEW SAYS OF THE TEXT IN IT (`selectable`), said once, on its surface; the page's own
 *  inheritance carries it to every run inside. One that says true is a selection SURFACE as well: a
 *  press in the gap between its blocks anchors on it. */
const saySelectable = (h, on) => RD.setSelectableRegion?.(h, on);
whenShown((h) => { const on = selectableHere(h); if (on !== undefined)
    saySelectable(h, on); });
provideSelects((h) => { if (shown(h))
    saySelectable(h, selectableHere(h)); });
/** A theme's scroll bar piece (style.md V.5): in a program that keeps `ScrollBarHost` (a theme
 *  package with a `scrollBarPiece` keeps it), each view that can scroll gets one as it is first
 *  shown, built before the view's children are shown so it is shown with them. A program without
 *  the class pays one lookup per program. */
const BAR_TEMPLATE = new Map();
const HAS_BAR = [];
forgetIn(BAR_TEMPLATE);
forgetAt(HAS_BAR);
whenShown((h) => {
    const t = tmplOf[h];
    if (t === undefined || t.cls.family !== "view" || HAS_BAR[h] === true || t.cls.name === "ScrollBarHost" || !mayScroll(t))
        return;
    const root = rootOf(h);
    let bar = BAR_TEMPLATE.get(root);
    if (bar === undefined) {
        bar = null;
        try {
            bar = templateFor("ScrollBarHost", root, false);
        }
        catch {
            bar = null;
        }
        BAR_TEMPLATE.set(root, bar);
    }
    if (bar === null)
        return;
    HAS_BAR[h] = true;
    addChild(h, build(bar, h, root));
});
/** A view built scrolling keeps its reader's place from the start — before it is shown, so a pane
 *  read from its end opens there (its offset held for the surface it gets). */
function bindAnchor(h) {
    if (!mayScroll(tmplOf[h]) && !(SIDE_VALUES[h] != null && "scrolls" in SIDE_VALUES[h]))
        return;
    const ax = value(h, "scrolls");
    if (ax === "y" || ax === "both")
        installScrollAnchor(h);
}
/** Can a view of `t` scroll (its class's default, written, by a rule or a State)? */
function mayScroll(t) {
    const def = t.cls.attrs.scrolls?.def;
    return def === "y" || def === "both" || maySet(t, "scrolls");
}
/** A view's role by what it holds (native-text.ts gives it: a view holding a field is one). */
// (hoisted, uninitialized: registered by a module that may load first — the engine's modules import
// one another in a cycle; an initializer would overwrite the registration)
// eslint-disable-next-line no-var
var LEAF_ROLE;
export function provideLeafRole(f) { LEAF_ROLE = f; }
/** Where the kernel finds each field it reads on every view: its place in that fixed prefix. */
export function kernelViewLayout() {
    const out = {};
    CORE_FIELDS.forEach((f, i) => { out[f] = i; });
    EXT_FIELDS.forEach((f, i) => { out[f] = i; });
    out.xbase = FIXED.indexOf("$xbase");
    return out;
}
/** Every transform attribute, for a host that writes a view whole (build.ts realize). */
export const TRANSFORM_ATTRS = TRANSFORM;
/** An overlay's policy or visibility changed: listed as open, or not (outside.ts). */
function overlayMoved(h) { const v = objectOf(h); NOTED.set(h, v); noteOverlay(v); }
/** The overlays noted: one discarded while open (its `exists` turned false) is open no longer. */
const NOTED = new Map();
onForget((h) => { const v = NOTED.get(h); if (v !== undefined) {
    NOTED.delete(h);
    overlayGone(v);
} });
/** A mark assistive technology reads, set after the view was shown (engine/semantics.ts takes it). */
let MARKED = null;
export function provideSemanticsMarked(f) { MARKED = f; }
function semanticsMarked(h) { MARKED?.(h); }
//# sourceMappingURL=view.js.map