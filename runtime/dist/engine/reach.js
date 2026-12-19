// engine/reach — the box each view's subtree could answer a hit in, by handle.
//
// REACH: in a view's own frame, the box holding everything its subtree could answer a hit with —
// its own box, joined with each child's reach carried into it, where the view lets its children's
// hits past its own edge (not a scroller's, not past a clip but for children that ignore it). The
// hit walk (hit-walk.ts, through interaction.ts) passes over a child whose reach misses the point,
// so a walk costs about the tree's depth.
//
// Kept per handle in number arrays — no object per view — and worked out lazily, once after any
// geometry changed: `markReach(h)` (from the host write of every box, place, transform, scroll and
// clip attribute, and from a child list changing) makes `h`'s reach and its ancestors' stale, a view
// moving changes what its ancestors hold and nothing else, so a walk while something animates works
// out one chain, not the tree. A walk reads one cell in their stead (interaction.ts GEOMETRY).
//
// A child's reach CARRIED into its parent's frame — the box its parent joins — is kept with the
// version of the child's reach and the parent's content origin it was carried from, so a view whose
// child moved joins its other children's boxes as they were.
//
// Values are read as a handler reads them (values.ts `value`), untracked: the walk's caller
// subscribes to the one cell.
import { tmplOf, kids, parentOf, alive, onForget, paintsElsewhere } from "./store.js";
import { value, sharesExtension } from "./values.js";
import { boxThrough, fromParts, IDENTITY } from "../affine.js";
import { insetLead } from "../value.js";
import { geometryMoved, provideReach } from "../interaction.js";
import { handleOf } from "./objects.js";
/** What a view's reach is: a box, nothing (it is hidden), or everything (something in it leaves its
 *  plane, or has no finite box). */
const BOX = 1, NONE = 2, UNBOUNDED = 3;
let N = 0;
let STATE = new Uint8Array(0), STALE = new Uint8Array(0), GEN = new Uint32Array(0), VER = new Float64Array(0);
let X0 = new Float64Array(0), Y0 = new Float64Array(0), X1 = new Float64Array(0), Y1 = new Float64Array(0);
// (carried into the parent's frame: the state and box, the child's version and the parent's origin)
let CSTATE = new Uint8Array(0), CVER = new Float64Array(0), COX = new Float64Array(0), COY = new Float64Array(0);
let CX0 = new Float64Array(0), CY0 = new Float64Array(0), CX1 = new Float64Array(0), CY1 = new Float64Array(0);
let gen = 1, version = 0;
function room(h) {
    if (h < N)
        return;
    const n = Math.max(1024, N * 2, h + 1);
    const u8 = (a) => { const b = new Uint8Array(n); b.set(a); return b; };
    const f64 = (a) => { const b = new Float64Array(n); b.set(a); return b; };
    STATE = u8(STATE);
    STALE = u8(STALE);
    CSTATE = u8(CSTATE);
    const g = new Uint32Array(n);
    g.set(GEN);
    GEN = g;
    VER = f64(VER);
    X0 = f64(X0);
    Y0 = f64(Y0);
    X1 = f64(X1);
    Y1 = f64(Y1);
    CVER = f64(CVER);
    COX = f64(COX);
    COY = f64(COY);
    CX0 = f64(CX0);
    CY0 = f64(CY0);
    CX1 = f64(CX1);
    CY1 = f64(CY1);
    N = n;
}
// (a handle given to another view starts with nothing worked out)
onForget((h) => { if (h < N) {
    GEN[h] = 0;
    CVER[h] = 0;
    STALE[h] = 0;
} });
/** `h`'s box, place, transform, scroll, clip or children changed: its reach and its ancestors' are
 *  stale, and a walk's answer may have changed. */
export function markReach(h) {
    for (let x = h; x >= 0; x = parentOf[x]) {
        if (x < N)
            STALE[x] = 1;
    }
    geometryMoved();
}
/** Every reach is stale (a root shown or taken down). */
export function markAllReach() {
    gen = gen === 0xffffffff ? 1 : gen + 1;
    geometryMoved();
}
const VIEW = (h) => h >= 0 && alive(h) && tmplOf[h].cls.family === "view";
/** A view's paint transform (null: it leaves its plane). A view that shares its template's
 *  extension holds the template's values, worked out once per template. */
const SHARED = new WeakMap();
function transformOf(h) {
    if (!sharesExtension(h))
        return transformNow(h);
    const t = tmplOf[h];
    let a = SHARED.get(t);
    if (a === undefined)
        SHARED.set(t, (a = transformNow(h)));
    return a;
}
function transformNow(h) {
    const n = (name, d) => { const v = value(h, name); return typeof v === "number" ? v : d; };
    if (n("rotateX", 0) !== 0 || n("rotateY", 0) !== 0 || n("translateZ", 0) !== 0)
        return null;
    return fromParts({ scale: n("scale", 1), scaleX: n("scaleX", 1), scaleY: n("scaleY", 1), rotation: n("rotation", 0),
        skewX: n("skewX", 0), skewY: n("skewY", 0), pivotX: n("pivotX", 0), pivotY: n("pivotY", 0) });
}
/** Work out `h`'s reach if it is stale: its state (the box is in X0…Y1). */
function reachOf(h) {
    room(h);
    if (GEN[h] === gen && STALE[h] === 0)
        return STATE[h];
    STALE[h] = 0;
    let st = NONE, x0 = 0, y0 = 0, x1 = 0, y1 = 0;
    if (value(h, "visible")) {
        const w = value(h, "width"), ht = value(h, "height");
        st = BOX;
        x0 = Math.min(0, w);
        y0 = Math.min(0, ht);
        x1 = Math.max(0, w);
        y1 = Math.max(0, ht);
        // a scroller answers only inside its frame; a clip only inside its box, but for the children
        // that ignore it
        const scroller = value(h, "scrolls") !== "none";
        const clip = value(h, "clip"), clips = clip !== null && clip !== false && clip !== "";
        const pad = value(h, "padding");
        const leadX = pad === undefined || pad === 0 ? 0 : insetLead(pad, "x"), leadY = pad === undefined || pad === 0 ? 0 : insetLead(pad, "y");
        // its children that paint in it, then the views that paint in it though declared elsewhere
        if (!scroller) {
            const guests = GUESTS !== undefined ? GUESTS(h) : NO_GUESTS;
            const ks = kids[h], n = ks.length + guests.length;
            for (let i = 0; i < n; i++) {
                const c = i < ks.length ? ks[i] : guests[i - ks.length];
                if (!VIEW(c) || (i < ks.length && paintsElsewhere(c)))
                    continue;
                if (clips && value(c, "ignoreClip") !== true)
                    continue;
                const cs = carried(c, leadX, leadY);
                if (cs === NONE)
                    continue;
                if (cs === UNBOUNDED) {
                    st = UNBOUNDED;
                    break;
                }
                x0 = Math.min(x0, CX0[c]);
                y0 = Math.min(y0, CY0[c]);
                x1 = Math.max(x1, CX1[c]);
                y1 = Math.max(y1, CY1[c]);
            }
        }
    }
    // (stored once its children are done: working them out may have made the arrays anew)
    STATE[h] = st;
    X0[h] = x0;
    Y0[h] = y0;
    X1[h] = x1;
    Y1[h] = y1;
    GEN[h] = gen;
    VER[h] = ++version;
    return st;
}
/** `c`'s reach in its parent's frame, the parent's content origin at (`leadX`, `leadY`): its state
 *  (the box is in CX0…CY1). */
function carried(c, leadX, leadY) {
    const cs = reachOf(c), ver = VER[c];
    if (CVER[c] === ver && COX[c] === leadX && COY[c] === leadY)
        return CSTATE[c];
    let st = NONE;
    if (cs !== NONE) {
        const a = cs === UNBOUNDED ? null : transformOf(c);
        if (a === null || !Number.isFinite(X0[c] + X1[c] + Y0[c] + Y1[c]))
            st = UNBOUNDED;
        else {
            // the child's frame into this one: its paint transform, its place, this content origin
            const ox = value(c, "x") + leadX, oy = value(c, "y") + leadY;
            if (a === IDENTITY) {
                CX0[c] = X0[c] + ox;
                CY0[c] = Y0[c] + oy;
                CX1[c] = X1[c] + ox;
                CY1[c] = Y1[c] + oy;
            }
            else {
                const b = boxThrough(a, X0[c], Y0[c], X1[c] - X0[c], Y1[c] - Y0[c]);
                CX0[c] = b.x + ox;
                CY0[c] = b.y + oy;
                CX1[c] = b.x + b.width + ox;
                CY1[c] = b.y + b.height + oy;
            }
            st = BOX;
        }
    }
    CSTATE[c] = st;
    CVER[c] = ver;
    COX[c] = leadX;
    COY[c] = leadY;
    return st;
}
/** The views painting in a view though declared elsewhere (classes/view.ts provides it). */
// (hoisted, uninitialized: provided by a module that may load first in the import cycle)
// eslint-disable-next-line no-var
var GUESTS;
export function provideReachGuests(f) { GUESTS = f; }
const NO_GUESTS = Object.freeze([]);
// the hit walk's reach of a view (interaction.ts): one object, read at once by the walk
const EVERYWHERE = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity };
const OUT = { x0: 0, y0: 0, x1: 0, y1: 0 };
provideReach((v) => {
    const h = handleOf(v);
    if (h < 0 || !alive(h))
        return null;
    const st = reachOf(h);
    if (st === NONE)
        return null;
    if (st === UNBOUNDED)
        return EVERYWHERE;
    OUT.x0 = X0[h];
    OUT.y0 = Y0[h];
    OUT.x1 = X1[h];
    OUT.y1 = Y1[h];
    return OUT;
});
//# sourceMappingURL=reach.js.map