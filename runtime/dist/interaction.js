// interaction — the pointer-interaction intrinsics: per-view `hovered` and
// `pressed`, read-only, chain-based, and pay-per-use.
//
// THE MODEL. `hovered` is true for the topmost visible view under the pointer
// AND every ancestor of it — the *hit chain* — never for a view that merely
// contains the point under something else (occlusion-correct: a transparent
// "activation glass" laid over a window's content suppresses every hover
// beneath it, which is how an app expresses inactive-window policy with one
// view). `pressed` is true for a view on the chain captured at pointer-down
// while it is STILL on the live chain — drag off a button and it un-presses,
// drag back and it re-presses, the platform rule. On touch there is no hover
// (`app.pointerHovering` is the gate), while `pressed` works as the touch feedback.
//
// THE MECHANISM is the language's own: one internal Constraint per app — the
// DRIVER — whose compute reads `app.pointerX`/`pointerY`/`pointerDown` and
// walks the tree geometrically, all under tracking. The walk's geometry reads
// (x, y, width, height, scale, clip, visible, and the child list) become the
// driver's dependencies, rebuilt each run — so a view that springs beneath a
// stationary cursor re-fires the chain exactly like a pointer move does. No
// listeners, no polling: hover is a standing relationship like everything else.
//
// PAY-PER-USE by lazy materialization: a view gets an interaction record (two
// booleans + two Cells) the first time anything reads its `hovered`/`pressed`
// — and the driver exists only once the first record under its app does. A
// program that never reads them allocates nothing and never walks.
//
// The attributes are schema-`readOnly` (schema.ts): an author write is a
// compile error, like `contentWidth`. The keyboard-activation flash a control
// wants is NOT this fact — that is the control's own state (library
// `Control.flash`), composed with these in a constraint.
//
// View-free on purpose: hosts are typed structurally and view.ts injects its
// own instance test at module init, so view.ts can import this module without
// a cycle.
import { Cell, Constraint, afterSettle, isSettling, untracked } from "./reactive.js";
import { onDiscard } from "./view-facts.js";
import { affineFit, childHomography, unprojectChild } from "./projective.js";
import { leavesPlane, IDENTITY as IDENTITY_AFFINE, apply as applyAffine, boxThrough as boxThroughAffine, compose as composeAffine, fromParts as affineFromParts, invert as invertAffine, isIdentity as affineIsIdentity, rotationOf as affineRotationOf, scaleOf as affineScaleOf } from "./affine.js";
import { walkHit } from "./hit-walk.js";
import { insetLead } from "./value.js";
import { diag } from "./errors.js";
import { pressLookWithheld, lastFingerAmbiguous, PRESS_LOOK_DELAY } from "./pointer-dispatch.js";
/** The parent's CONTENT ORIGIN on one axis — the leading inset every child's
 *  `x`/`y` is measured from (view.ts `padding`). 0, cheaply, for the view that
 *  never named one. */
function contentLead(v, axis) {
    const p = v.padding;
    if (p === undefined || p === 0)
        return 0;
    return insetLead(p, axis);
}
/** Narrate the hit walk at a root-FRAME point: what it descended into, what it
 *  skipped and why, and what finally took the point (or that nothing did).
 *
 *  The narration comes from instrumenting THE walk, never from a second one
 *  that re-derives the rules — a duplicate diagnostic that disagrees with the
 *  real router is worse than none, and duplicated hit logic is precisely what
 *  produced the desktop's mis-hit corner and the Inspector's blind highlight.
 *  Costs nothing when unused: the collector is optional and the notes are only
 *  built when one is passed. */
export function traceHitAt(root, x, y, pierce = false) {
    const notes = [];
    if (!isView(root))
        return { hit: null, notes };
    return { hit: leafAt(root, x, y, pierce, notes), notes };
}
let isView = (_n) => false;
/** view.ts calls this once at module init — the injected instance test. */
export function initInteraction(test) {
    isView = test;
}
const APPS = new WeakMap();
/** Reads on a not-yet-attached view (no root) park here and migrate on the
 *  first read after attach. Weak: a discarded detached view carries its rec away. */
const ORPHANS = new WeakMap();
/** THE VIEW→CHILD TRANSFORM — a point in `v`'s FRAME space (its own box,
 *  [0,width]×[0,height] the visible frame) to the same point in child `c`'s
 *  frame space. THE complete inverse of the paint transform, all three terms:
 *
 *    1. the parent's SCROLL — a scrolling parent's content is translated by
 *       the platform (the browser's scroller, the canvas compositor's offset);
 *       no view's `x`/`y` changes, so the walk must add the offset back. The
 *       one exception is frame chrome: an `ignoreScroll` child rides the
 *       frame, unshifted (the DOM realizes it by reparenting into a sticky
 *       frame; here it is a term that doesn't apply);
 *    2. the child's translate (`x`, `y`);
 *    3. the child's scale about its pivot;
 *    4. the child's rotation about the same pivot (Part II) — inverted
 *       after the scale, matching the paint order scale-then-rotate (the
 *       two commute for uniform scale, so this order is a statement, not a
 *       load-bearing choice). CSS-only approaches fake rotated hit-testing;
 *       this walk must not — `hovered`/`pressed`/claims/`Inspect.at` and
 *       `explainHit` all ride it.
 *
 *  Frame space is the invariant that makes every level uniform: the pointer
 *  enters at the root in VIEWPORT coordinates — which ARE the root's frame
 *  coordinates (the page realization scrolls the root's content, not its
 *  frame) — and each descent lands in the child's frame. Omitting term 1 was
 *  the scroll-blind-walk bug (measured 2026-07-30: every `pressed` below the
 *  fold landed on the view a full scrollY away); the canvas backend's hit walk
 *  had all three terms all along (canvas-backend `hit`), which is exactly the
 *  drift the ONE-WALK rule below exists to prevent. */
/** A view's own paint transform as a matrix (the attributes may be absent on
 *  a minimal InteractionView — treated as their defaults). */
function localAffine(v) {
    const w = v;
    return affineFromParts({ scale: v.scale, scaleX: w.scaleX ?? 1, scaleY: w.scaleY ?? 1, rotation: v.rotation,
        skewX: w.skewX ?? 0, skewY: w.skewY ?? 0, pivotX: v.pivotX, pivotY: v.pivotY });
}
/** The homography of a child that leaves its plane (rotateX/rotateY/translateZ),
 *  local → parent, or null for one that stays in it. */
function homographyOf(parent, c) {
    return leavesPlane(c) ? childHomography(parent, c, () => localAffine(c)) : null;
}
function toChildLocal(v, c, lx, ly) {
    if (v.scrolls !== "none" && !c.ignoreScroll) {
        lx += v.scrollX;
        ly += v.scrollY;
    }
    // 1½. the parent's CONTENT ORIGIN — a padded view's children are positioned
    //     from inside its insets, so `x = 0` is the inset and not the edge. It
    //     sits here, after the scroll and before the child's own translate,
    //     because that is where it sits in the forward direction too
    //     (rootTransform below composes the two in the same order): the scroll
    //     moves the content, the inset says where the content BEGINS. Unlike
    //     the scroll term it applies to EVERY child — chrome, `ignoreLayout`,
    //     self-placing — because the content box belongs to the parent, not to
    //     whatever arranges it (RULED 2026-09-19).
    lx -= contentLead(v, "x");
    ly -= contentLead(v, "y");
    // a child that leaves its plane: unproject through the parent's eye
    // (projective.ts) — the homography carries the child's position too
    const h3 = homographyOf(v, c);
    // (behind the eye, or a hidden back face: nothing to hit)
    if (h3 !== null)
        return unprojectChild(h3, c, lx, ly);
    let cx = lx - c.x;
    let cy = ly - c.y;
    // the view's own paint transform, inverted — ONE matrix for scale, per-axis
    // scale, skew and rotation about the pivot (affine.ts; graphics-pass.md §5)
    const m = localAffine(c);
    if (!affineIsIdentity(m))
        [cx, cy] = applyAffine(invertAffine(m), cx, cy);
    return [cx, cy];
}
/** The views as the hit walk reads them (hit-walk.ts). A shape or rounded clip
 *  is tested exactly where the view's renderer can (its surface's
 *  `insideClip`), as its box otherwise. All attribute reads here run inside the
 *  driver's tracked compute — they ARE the dependencies. */
/** The view a view PAINTS in (planes.md §3.1): its `paintsIn` when that is not
 *  its parent, else its parent. Paint, hit and root geometry follow it. */
export function paintParentOf(v) {
    const p = v.paintsIn;
    if (isView(p) && p !== v.parent)
        return p;
    return isView(v.parent) ? v.parent : null;
}
/** Does `a` paint above `b` — later along the paint tree, where their paths from
 *  the root part? null when they share no root (one in a hosted program). */
export function paintsAbove(a, b) {
    const path = (v) => {
        const out = [];
        for (let n = v; n !== null; n = paintParentOf(n))
            out.unshift(n);
        return out;
    };
    const pa = path(a), pb = path(b);
    if (pa[0] !== pb[0])
        return null;
    let i = 0;
    while (i < pa.length && i < pb.length && pa[i] === pb[i])
        i++;
    if (i === pa.length || i === pb.length)
        return pa.length > pb.length; // one holds the other: the inner paints on top
    const kids = paintChildren(pa[i - 1]);
    return kids.indexOf(pa[i]) > kids.indexOf(pb[i]);
}
/** What paints above `v`'s layer: at each level of the paint tree from the layer
 *  `v` paints in out to its root, the views painted after its branch — a toast's
 *  notice layer over a sheet's overlay layer. What an open modal leaves live
 *  (semantics, focus); beside it, in its own layer, is what it blocks. */
export function paintedAbove(v) {
    const out = [];
    // a view, and the views painting in it or in anything it holds that are
    // declared elsewhere (a layer's guests): a walk of its children never meets them
    const within = (k) => out.some((o) => { for (let n = k; isView(n); n = n.parent)
        if (n === o)
            return true; return false; });
    const take = (k) => {
        if (!within(k))
            out.push(k);
        const guests = k.$paintGuests ?? [];
        for (const g of guests)
            take(g);
        for (const c of k.children)
            if (isView(c))
                takeGuests(c);
    };
    const takeGuests = (k) => {
        for (const g of k.$paintGuests ?? [])
            take(g);
        for (const c of k.children)
            if (isView(c))
                takeGuests(c);
    };
    // from the layer above the modal's own out: beside it, in its own layer, is
    // what it blocks, whichever was written first
    const own = paintParentOf(v);
    for (let at = own, p = own !== null ? paintParentOf(own) : null; at !== null && p !== null; at = p, p = paintParentOf(p)) {
        const kids = paintChildren(p);
        for (let i = kids.indexOf(at) + 1; i > 0 && i < kids.length; i++) {
            const k = kids[i];
            if (isView(k))
                take(k);
        }
    }
    // only its own program's: a hosted program's dialog paints in its host's
    // window layer, and the host's views above that are not the dialog's
    const home = programOf(v);
    return out.filter((k) => programOf(k) === home);
}
/** The root of the program a view is declared in. */
function programOf(v) {
    let n = v;
    while (isView(n) && isView(n.parent))
        n = n.parent;
    return n;
}
/** A view's children as painted: its own, less those that paint elsewhere,
 *  then the views painting in it though declared elsewhere, in entry order. */
function paintChildren(v) {
    const own = v.children;
    const guests = v.$paintGuests;
    const away = (c) => isView(c) && c.$paintsElsewhere?.() === true;
    let out = own.some(away) ? own.filter((c) => !away(c)) : own;
    if (guests !== undefined && guests.length > 0)
        out = out.concat(guests);
    return out;
}
const GEOMETRY = new Cell();
let geoDirty = true, geoGen = 0;
const REACH = new WeakMap();
let reachVer = 0;
// A child's reach carried into its parent's frame — the box its parent joins — kept with the child's
// reach version and the parent's content origin it was carried from: worked out again only when the
// child's own reach was (its place, size, transform or subtree marks it) or the parent's inset moved,
// so a view whose child moved joins its other children's boxes as they were.
const CARRIED = new WeakMap();
function carried(c, leadX, leadY) {
    const cr = reachOf(c);
    const ver = REACH.get(c).ver;
    const e = CARRIED.get(c);
    if (e !== undefined && e.ver === ver && e.ox === leadX && e.oy === leadY)
        return e.box;
    let box = null;
    if (cr !== null) {
        if (leavesPlane(c) || !Number.isFinite(cr.x0 + cr.x1 + cr.y0 + cr.y1))
            box = UNBOUNDED;
        else {
            // the child's frame into this one: its paint transform, its place, this content origin
            const b = boxThroughAffine(localAffine(c), cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0);
            const ox = c.x + leadX, oy = c.y + leadY;
            box = { x0: b.x + ox, y0: b.y + oy, x1: b.x + b.width + ox, y1: b.y + b.height + oy };
        }
    }
    CARRIED.set(c, { ver, ox: leadX, oy: leadY, box });
    return box;
}
const UNBOUNDED = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity };
/** Some view's box, place, transform, scroll, clip or children changed: every reach is stale.
 *  Given the view that changed (`view`), only its reach and its ancestors' are — a view moving
 *  changes what its ancestors hold, nothing else — so a walk while something animates recomputes one
 *  chain, not the tree. `null`: nothing's reach changed (a scroller's offset: its reach is its frame),
 *  but a walk's answer may have — the walk is run again. */
// (weak: a view discarded while marked is not kept by being marked — a strong set held every one
// until the next whole-tree reset)
let STALE = new WeakSet();
export function markGeometry(view) {
    if (view === undefined)
        geoAll = true;
    else if (view !== null)
        for (let n = view; isView(n); n = n.parent)
            STALE.add(n);
    if (geoDirty)
        return;
    geoDirty = true;
    GEOMETRY.changed();
}
let geoAll = false;
function reachOf(v) {
    const m = REACH.get(v);
    if (m !== undefined && m.gen === geoGen && !STALE.has(v))
        return m.r;
    STALE.delete(v);
    let r = null;
    if (v.visible) {
        const w = v.width, h = v.height;
        r = { x0: Math.min(0, w), y0: Math.min(0, h), x1: Math.max(0, w), y1: Math.max(0, h) };
        // a scroller answers only inside its frame; a clip only inside its box, but
        // for the children that ignore it
        const scroller = v.scrolls !== "none";
        const clips = VIEWS.clips(v);
        const leadX = contentLead(v, "x"), leadY = contentLead(v, "y");
        for (const c of paintChildren(v)) {
            if (!isView(c))
                continue;
            if (scroller || (clips && !c.ignoreClip))
                continue;
            const b = carried(c, leadX, leadY);
            if (b === null)
                continue;
            if (b === UNBOUNDED) {
                r = UNBOUNDED;
                break;
            }
            r.x0 = Math.min(r.x0, b.x0);
            r.y0 = Math.min(r.y0, b.y0);
            r.x1 = Math.max(r.x1, b.x1);
            r.y1 = Math.max(r.y1, b.y1);
        }
    }
    REACH.set(v, { gen: geoGen, r, ver: ++reachVer });
    return r;
}
const VIEWS = {
    reach: (v) => {
        GEOMETRY.track();
        if (geoDirty) {
            geoDirty = false;
            if (geoAll) {
                geoAll = false;
                geoGen++;
                STALE = new WeakSet();
            }
        }
        return untracked(() => reachOf(v));
    },
    isNode: (c) => isView(c),
    children: (v) => paintChildren(v),
    visible: (v) => v.visible,
    width: (v) => v.width,
    height: (v) => v.height,
    scroller: (v) => v.scrolls !== "none",
    ignoresScroll: (v) => v.ignoreScroll,
    ignoresClip: (v) => v.ignoreClip,
    clips: (v) => v.clip !== null && v.clip !== false && v.clip !== "",
    insideClip: (v, lx, ly) => {
        // the renderer's answer where it shows the view (its path clip, wherever the path is kept)
        const r = v.$insideClip?.(lx, ly);
        if (r != null)
            return r;
        const s = v.$surface;
        return typeof s?.insideClip === "function" ? s.insideClip(lx, ly) : lx >= 0 && ly >= 0 && lx < v.width && ly < v.height;
    },
    toChild: (v, c, lx, ly) => toChildLocal(v, c, lx, ly),
};
// `pointerEvents = "none"` switches a view and everything inside it off for the
// pointer; a view below it that says `"auto"` switches its own part back on —
// the nearest authored value decides, as CSS's inherited `pointer-events` does
// (dom-backend reads it the same way). The Inspector's picker (`pierce`) wants
// what you can SEE, so it ignores the gate.
export function pointerOff(v) {
    for (let u = v; u != null; u = u.parent)
        if (u.pointerEvents !== "" && u.pointerEvents !== undefined)
            return u.pointerEvents === "none";
    return false;
}
const POINTABLE = (v) => pointerOff(v) ? diag `skipped — pointerEvents = "none" here or above it` : null;
const ANY = () => null;
// What a PRESS reaches: past views that declared no interest in the pointer —
// no handler, tip, link or scroll axis — to what is beneath, as the backends
// route a real press (dom-backend's sink walk, scene-walk's). The root always
// answers, so a press on nothing is the app's.
const PRESSABLE = (v) => {
    const gate = POINTABLE(v);
    if (gate !== null)
        return gate;
    const takes = v.$takesPointer;
    return v.parent == null || typeof takes !== "function" || takes.call(v) ? null : diag `skipped — it takes no presses (no handler, link, tip or scroll axis)`;
};
/** The view a real press at this point would reach — `hitAt` passing over views
 *  that take no presses, as the backends' input routing does. The checking
 *  tools ask this, so a press they refuse is one a person's would miss. */
export function pressAt(root, x, y) {
    return isView(root) ? walkHit(root, x, y, VIEWS, PRESSABLE) : null;
}
/** The topmost visible view whose box contains the point — THE hit walk
 *  (hit-walk.ts), read over the views. Exported because it is also the
 *  language's own hit test (View.viewAt / View.containsPoint, view.ts): what an
 *  app computes about "what is under this point" and what the runtime computes
 *  for `hovered` must be the same answer, from the same code. */
export function leafAt(v, lx, ly, pierce = false, trace) {
    return walkHit(v, lx, ly, VIEWS, pierce ? ANY : POINTABLE, trace);
}
/** The views a press at a point PRESSES: from where a real press goes (past
 *  views that take no presses — a row's own box over its controls) up through
 *  what holds it. The hover chain starts at the topmost view; this one at the
 *  press's target, so the control a finger is on shows pressed. */
function pressChainAt(app, x, y) {
    // the topmost view and what holds it, as ever (`pressed` is every view's
    // fact), and the press's target and what holds it — the same unless a view
    // that takes no presses lies over the target
    const chain = chainAt(app, x, y);
    let leaf = walkHit(app, x, y, VIEWS, PRESSABLE);
    while (leaf !== null) {
        chain.add(leaf);
        leaf = paintParentOf(leaf);
    }
    return chain;
}
function chainAt(app, x, y) {
    const chain = new Set();
    let leaf = leafAt(app, x, y);
    while (leaf !== null) {
        chain.add(leaf);
        leaf = paintParentOf(leaf);
    }
    return chain;
}
// THE USER'S SCROLL, anywhere: the scrollers whose `userScrolling` fact is on
// (view.ts reports each change). While one is, and the pointer rests, hover
// holds what it was — the platforms' rule (a browser re-tests hover when the
// pointer moves or the scroll ends, never on every frame of a fling), and the
// walk it skips is the whole tree, every frame the content moves under it.
const USER_SCROLLS = new Set();
const USER_SCROLL = new Cell();
export function noteUserScroll(scroller, active) {
    const was = USER_SCROLLS.size > 0;
    if (active)
        USER_SCROLLS.add(scroller);
    else
        USER_SCROLLS.delete(scroller);
    if ((USER_SCROLLS.size > 0) !== was)
        USER_SCROLL.changed();
}
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
/** A FINGER'S TAP IS SEEN. A tap lifts within a frame or two of landing —
 *  often inside one settle, so the press never reaches `pressed` at all — and a
 *  control's pressed look was never on screen: a mouse holds a button down, a
 *  finger does not. Told of each finger's down and lift as the events arrive
 *  (boot.ts), the views a quick tap pressed stay pressed until MIN_PRESS has
 *  gone by since it landed. A press that moved — a scroll took it — does not. */
const MIN_PRESS = 120;
export function noteFinger(app, phase, x, y) {
    if (!isView(app))
        return;
    const st = ensureApp(app), t = st.tap;
    if (phase === "down") {
        t.down = { x, y, at: now(), chain: pressChainAt(app, x, y) };
        return;
    }
    const d = t.down;
    t.down = null;
    if (d === null)
        return;
    const held = now() - d.at;
    if (Math.hypot(x - d.x, y - d.y) > 12)
        return;
    // a finger something could have scrolled had its look withheld until a still
    // moment (pointer-dispatch.ts): a tap lifting before then shows it now, as
    // iOS shows a button's highlight on the tap
    const withheld = lastFingerAmbiguous() && held < PRESS_LOOK_DELAY;
    if (!withheld && held >= MIN_PRESS)
        return;
    const keep = withheld ? MIN_PRESS : MIN_PRESS - held;
    if (t.timer !== null)
        clearTimeout(t.timer);
    t.echo = d.chain;
    t.ends.changed();
    t.timer = setTimeout(() => { t.timer = null; t.echo = null; t.ends.changed(); }, keep);
}
function ensureApp(app) {
    let state = APPS.get(app);
    if (state !== undefined)
        return state;
    // The press chain is a SNAPSHOT at the down edge; cleared on release.
    const press = { wasDown: false, chain: new Set() };
    const tap = { echo: null, ends: new Cell(), down: null, timer: null };
    const recs = new Map();
    let last = null;
    // the views whose record is true now (hovered or pressed): the next run's starting set
    const lit = new Set();
    let runs = 0;
    const driver = new Constraint("App.$interaction", () => {
        USER_SCROLL.track();
        tap.ends.track();
        // a finger that may be starting a scroll presses nothing visibly yet
        const withheld = pressLookWithheld();
        const x = app.pointerX;
        const y = app.pointerY;
        const down = app.pointerDown;
        const hovering = app.pointerHovering;
        // a scroll in progress under a resting pointer: hover holds (above)
        if (USER_SCROLLS.size > 0 && last !== null && last.x === x && last.y === y && last.down === down && last.hovering === hovering)
            return last.result;
        // the walk depends on GEOMETRY alone — every box, place, transform, scroll, clip and child list
        // that could move what is under the point marks it (markGeometry) — so its many reads are not
        // each a dependency of this rule
        GEOMETRY.track();
        const chain = hovering ? untracked(() => chainAt(app, x, y)) : new Set();
        if (down && !press.wasDown)
            press.chain = untracked(() => pressChainAt(app, x, y));
        if (!down)
            press.chain.clear();
        press.wasDown = down;
        // a mouse press releases when dragged off what it pressed — judged by the
        // press chain at the pointer, so a row's box over the control is not "off"
        const under = down && hovering && press.chain.size > 0 ? untracked(() => pressChainAt(app, x, y)) : null;
        const result = { chain, down: down && !withheld, hovering, under };
        last = { x, y, down, hovering, result };
        return result;
    }, (v) => {
        const { chain, down, hovering, under } = v;
        const settle = (view, rec) => {
            const h = chain.has(view);
            // A mouse press releases when dragged off the chain (platform rule);
            // a touch press (no hover chain) holds while the pointer is down.
            const p = (down && press.chain.has(view) && (hovering ? (under ?? chain).has(view) : true)) || (tap.echo !== null && tap.echo.has(view));
            if (h !== rec.hovered) {
                rec.hovered = h;
                rec.hCell.changed();
            }
            if (p !== rec.pressed) {
                rec.pressed = p;
                rec.pCell.changed();
            }
            if (h || p)
                lit.add(view);
        };
        // (only what can have changed: what was hovered or pressed, and what is now — every other
        // view's record is false and stays so; the whole set now and then, which also lets go of views
        // no longer in a tree. A run while something animates is one per settle, and a page holds
        // hundreds of views that read hovered.)
        if (++runs % 256 === 0) {
            lit.clear();
            for (const [view, rec] of recs) {
                if (view.parent === null && view !== app) {
                    recs.delete(view);
                    continue;
                }
                settle(view, rec);
            }
            return;
        }
        const touch = new Set(lit);
        lit.clear();
        for (const x of chain)
            touch.add(x);
        for (const x of press.chain)
            touch.add(x);
        if (under !== null)
            for (const x of under)
                touch.add(x);
        if (tap.echo !== null)
            for (const x of tap.echo)
                touch.add(x);
        for (const view of touch) {
            const rec = recs.get(view);
            if (rec !== undefined)
                settle(view, rec);
        }
    });
    state = { recs, press, driver, booked: false, tap };
    APPS.set(app, state);
    // the driver leaves with its App: it reads the module's scroll cell, which
    // would otherwise hold it, and through it the discarded program, for good
    onDiscard(app, () => {
        APPS.delete(app);
        driver.dispose();
        if (tap.timer !== null)
            clearTimeout(tap.timer);
        tap.ends.free();
    });
    return state;
}
function recOf(view) {
    const root = view.$root;
    if (root !== null && root !== undefined && isView(root)) {
        const state = ensureApp(root);
        let r = state.recs.get(view);
        if (r === undefined) {
            // A parked pre-attach rec migrates in, keeping any subscribers wired to it.
            r = ORPHANS.get(view) ?? { hovered: false, pressed: false, hCell: new Cell(), pCell: new Cell() };
            state.recs.set(view, r);
            // The record leaves with its view. The driver's own pruning (a view no
            // longer in the tree) saw only the root of a torn-down subtree — its
            // descendants keep their parent — and ran only when the pointer moved, so
            // every hoverable view inside a discarded row stayed here for good, and
            // with it the view and everything it held (2026-11-01: ~330 views and
            // ~3.5 MB of heap per pass through a chat app's six conversations).
            const st = state, rec = r;
            onDiscard(view, () => { if (st.recs.get(view) === rec)
                st.recs.delete(view); rec.hCell.free(); rec.pCell.free(); });
            // The record must reflect the CURRENT chain before anything is drawn —
            // the driver re-runs, sees the new record, and lands its truth. Records
            // arriving inside a settle (a list building rows) share ONE run at its
            // close — the hit walk is the whole tree, and one per row was the cost
            // of every row a scroll builds; outside a settle the run is immediate.
            if (!isSettling())
                state.driver.run();
            else if (!state.booked) {
                state.booked = true;
                const st = state;
                afterSettle(() => { st.booked = false; st.driver.run(); });
            }
        }
        return r;
    }
    let r = ORPHANS.get(view);
    if (r === undefined) {
        r = { hovered: false, pressed: false, hCell: new Cell(), pCell: new Cell() };
        ORPHANS.set(view, r);
    }
    return r;
}
/** The view under a point in the root's FRAME space (viewport coordinates for
 *  a top-level app) — the walk's own space. view.ts wraps it as
 *  `app.viewAt(x, y)` with the CONTENT-space contract the language documents
 *  (root-space, pairing with drag coordinates), converting at that boundary;
 *  the Inspector's picker calls it directly (its overlay is viewport-fixed).
 *  Same walk the pointer is routed by: clip shapes, scale and pivot,
 *  `pointerEvents: "none"`, `ignoreClip`, and every scroll regime count
 *  exactly as they do for a real press. Returns the deepest (topmost) view;
 *  walk `.parent` for an eligible ancestor. `except` — a view the walk passes
 *  over with everything in it, as if it were not there: the ghost a drag
 *  carries under the pointer, whose labels would otherwise be the answer. */
export function hitAt(root, x, y, pierce = false, except = null) {
    if (!isView(root))
        return null;
    if (except === null || except === undefined)
        return leafAt(root, x, y, pierce);
    const past = { ...VIEWS, visible: (n) => n !== except && VIEWS.visible(n) };
    return walkHit(root, x, y, past, pierce ? ANY : POINTABLE);
}
/** Does `view`'s own box contain this point, given in the root's CONTENT
 *  space (the language's root-space — what drag events carry)? Geometry only —
 *  occlusion is `hitAt`'s question — so a view can ask "is the pointer within
 *  me" without a tree walk. */
export function boxContains(view, x, y) {
    const [lx, ly] = rootToLocal(view, x, y);
    return lx >= 0 && ly >= 0 && lx <= view.width && ly <= view.height;
}
/** A point in the root's CONTENT space (the language's root-space) as `view`'s
 *  own local point. Walks down from the root accumulating the transform, so it
 *  honours exactly the scroll/scale/pivot/3D inversion the routed hit does.
 *  Content space in, so the ROOT's own scroll is already in the coordinates
 *  (frame = content − scroll); each descent then re-applies each level's
 *  terms. The one conversion every pointer event's local `x`/`y` comes from. */
export function rootToLocal(view, x, y) {
    const chain = [];
    for (let n = view; isView(n); n = n.parent)
        chain.push(n);
    const rootV = chain[chain.length - 1];
    let lx = x - rootV.scrollX;
    let ly = y - rootV.scrollY;
    for (let i = chain.length - 2; i >= 0; i--) {
        [lx, ly] = toChildLocal(chain[i + 1], chain[i], lx, ly);
    }
    return [lx, ly];
}
/** The COMPOSED view→root-frame transform — every level's scale-then-rotate
 *  about its pivot (F(p) = pivot + s·R(rot)(p − pivot), the forward of
 *  toChildLocal's terms 3–4), translate, and scroll subtraction folded into
 *  ONE similarity {scale, rotation, tx, ty}: a point p in `view`'s frame
 *  space lands at (tx, ty) + scale·R(rotation)(p). Omitting the transform
 *  terms was the scale-blind twin of the scroll-blind-walk bug: a view under
 *  scaled ancestors reported the Σ(local x) position while paint and the hit
 *  walk agreed on the composed one (field report 2026-08-13, repro B: 320 vs
 *  the real 250).
 *
 *  `stopAt` (exclusive) bounds the walk for CONTENT-space geometry — the
 *  focus ring's travel home stops at its scroller, before that scroller's own
 *  translate and (deliberately unread) scroll offset. */
export function rootTransform(view, stopAt = null) {
    // the composed matrix, local → root: lift through each ancestor's own
    // transform (about its pivot), then its position, then its parent's scroll
    let m = IDENTITY_AFFINE;
    for (let n = view; n !== null && n !== stopAt;) {
        const p = paintParentOf(n);
        const h3 = homographyOf(p, n);
        if (h3 !== null) {
            // a 3D view lifts by the affine that agrees with its projection at the
            // box's corners — the similarity-shaped reading of a projective map
            m = composeAffine(affineFit(h3, n.width, n.height), m);
        }
        else {
            const own = localAffine(n);
            if (!affineIsIdentity(own))
                m = composeAffine(own, m);
            m = composeAffine([1, 0, 0, 1, n.x, n.y], m);
        }
        if (p === stopAt)
            break; // content space: the boundary's own scroll — and its own inset — are not crossed
        // the parent's content origin, lifting n's box out of the content box and
        // into the parent's own (toChildLocal's term 1½, run forwards)
        if (p !== null) {
            const lx = contentLead(p, "x");
            const ly = contentLead(p, "y");
            if (lx !== 0 || ly !== 0)
                m = composeAffine([1, 0, 0, 1, lx, ly], m);
        }
        if (p !== null && p.scrolls !== "none" && !n.ignoreScroll) {
            m = composeAffine([1, 0, 0, 1, -p.scrollX, -p.scrollY], m);
        }
        n = p;
    }
    // the similarity-shaped facts a general matrix "is": √|det| and its rotation
    return { scale: affineScaleOf(m), rotation: affineRotationOf(m), tx: m[4], ty: m[5], matrix: m };
}
/** A view's frame mapped into the OUTERMOST program's frame space: its own
 *  root's frame first, then on from that root through the island that hosts
 *  it (a hosted program's root frame is its island's frame), program by
 *  program. The panning of an oversized tenant inside its island's box is
 *  not counted. */
export function outerAffine(view) {
    let m = rootTransform(view).matrix;
    let r = view;
    for (let p = paintParentOf(r); p !== null; p = paintParentOf(r))
        r = p;
    for (let island = hostIslandOf(r); island !== null;) {
        m = composeAffine(rootTransform(island).matrix, m);
        let ir = island;
        for (let p = paintParentOf(ir); p !== null; p = paintParentOf(ir))
            ir = p;
        island = hostIslandOf(ir);
    }
    return m;
}
function hostIslandOf(root) {
    const h = root.$hostIsland;
    return isView(h) ? h : null;
}
/** The similarity from `from`'s frame to `to`'s, across the islands between
 *  their programs. */
export function transformBetween(from, to) {
    const m = composeAffine(invertAffine(outerAffine(to)), outerAffine(from));
    return { x: m[4], y: m[5], scale: affineScaleOf(m), rotation: affineRotationOf(m) };
}
/** A view's origin in the ROOT'S FRAME space (viewport coordinates for a
 *  top-level app) — the composed transform of (0, 0). Shared for the same
 *  reason the walk is: the Inspector's highlight accumulated x/y by hand and
 *  was blind to every scroll regime. */
export function rootFrameOrigin(view) {
    const t = rootTransform(view);
    return { x: t.tx, y: t.ty };
}
/** The root-frame AXIS-ALIGNED BOX of a local rect (default the view's whole
 *  frame, [0,width]×[0,height]) — the four corners through the composed
 *  transform, min/maxed. What every overlay that DRAWS a box must use: an
 *  origin from the walk paired with the LOCAL width/height boxes a scaled
 *  view at its unscaled size (the Inspector-highlight/tooltip/focus-ring
 *  defect this replaced, 2026-08-13). `stopAt` as in rootTransform. */
export function rootFrameBox(view, rect, stopAt = null) {
    const t = rootTransform(view, stopAt);
    const rx = rect?.x ?? 0;
    const ry = rect?.y ?? 0;
    const rw = rect?.w ?? view.width;
    const rh = rect?.h ?? view.height;
    const box = boxThroughAffine(t.matrix, rx, ry, rw, rh);
    return { ...box, scale: t.scale };
}
/** The tracked read behind `View.hovered`. */
/** The cells behind a view's `hovered` and `pressed` (a runtime that says whose cell each is: a list
 *  sharing a rule across its rows must see that one row's `hovered` is not another's). */
export function interactionCells(view) {
    const r = recOf(view);
    return [r.hCell, r.pCell];
}
export function readHovered(view) {
    const r = recOf(view);
    r.hCell.track();
    return r.hovered;
}
/** The tracked read behind `View.pressed`. */
export function readPressed(view) {
    const r = recOf(view);
    r.pCell.track();
    return r.pressed;
}
//# sourceMappingURL=interaction.js.map