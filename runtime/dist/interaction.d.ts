import { Cell } from "./reactive.js";
import { type Affine } from "./affine.js";
import { type HitNote as WalkNote } from "./hit-walk.js";
import { type Inset } from "./value.js";
/** The geometry surface the chain walk reads — structurally, any View. */
export interface InteractionView {
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
    pivotX: number;
    pivotY: number;
    /** Painted rotation in degrees, clockwise, about the same pivot — the
     *  fourth transform term (Part II); the walk inverts it like scale. */
    rotation: number;
    clip: string | boolean | null;
    visible: boolean;
    pointerEvents: string;
    ignoreClip: boolean;
    /** The scroll regime facts (view.ts): which axes this view scrolls, its
     *  live offsets, and whether it opts out of its parent's regime. The
     *  transform below is incomplete without them — a scrolled parent's content
     *  is translated by the platform, and that translation is as much a part of
     *  the view→child transform as `x`/`y` and `scale` are. */
    scrolls: string;
    scrollX: number;
    scrollY: number;
    ignoreScroll: boolean;
    /** The CONTENT INSET (`View.padding`): a padded view's children are
     *  positioned from its content origin, so the parent→child transform
     *  carries the leading inset as a translate — exactly like the scroll
     *  offset above, and for the same reason. Optional on the structural type:
     *  a minimal test view may omit it, and 0 is the answer then. */
    padding?: Inset;
    parent: unknown;
    $root: unknown;
    children: readonly unknown[];
}
/** The app surface the driver reads. */
export interface InteractionApp extends InteractionView {
    pointerX: number;
    pointerY: number;
    pointerDown: boolean;
    pointerHovering: boolean;
}
/** One decision the hit walk made, for `traceHitAt` below. Carries the VIEW
 *  rather than a name: this module is deliberately view-free (structural
 *  typing, no import of view.ts), so naming is the caller's job — inspect.ts
 *  maps each to its path. */
/** One step of a narrated walk over the views (hit-walk.ts HitNote). */
export type HitNote = WalkNote<InteractionView>;
/** Narrate the hit walk at a root-FRAME point: what it descended into, what it
 *  skipped and why, and what finally took the point (or that nothing did).
 *
 *  The narration comes from instrumenting THE walk, never from a second one
 *  that re-derives the rules — a duplicate diagnostic that disagrees with the
 *  real router is worse than none, and duplicated hit logic is precisely what
 *  produced the desktop's mis-hit corner and the Inspector's blind highlight.
 *  Costs nothing when unused: the collector is optional and the notes are only
 *  built when one is passed. */
export declare function traceHitAt(root: unknown, x: number, y: number, pierce?: boolean): {
    hit: InteractionView | null;
    notes: HitNote[];
};
/** view.ts calls this once at module init — the injected instance test. */
export declare function initInteraction(test: (n: unknown) => n is InteractionView): void;
/** The views as the hit walk reads them (hit-walk.ts). A shape or rounded clip
 *  is tested exactly where the view's renderer can (its surface's
 *  `insideClip`), as its box otherwise. All attribute reads here run inside the
 *  driver's tracked compute — they ARE the dependencies. */
/** The view a view PAINTS in (planes.md §3.1): its `paintsIn` when that is not
 *  its parent, else its parent. Paint, hit and root geometry follow it. */
export declare function paintParentOf(v: InteractionView): InteractionView | null;
/** Does `a` paint above `b` — later along the paint tree, where their paths from
 *  the root part? null when they share no root (one in a hosted program). */
export declare function paintsAbove(a: InteractionView, b: InteractionView): boolean | null;
/** What paints above `v`'s layer: at each level of the paint tree from the layer
 *  `v` paints in out to its root, the views painted after its branch — a toast's
 *  notice layer over a sheet's overlay layer. What an open modal leaves live
 *  (semantics, focus); beside it, in its own layer, is what it blocks. */
export declare function paintedAbove(v: InteractionView): InteractionView[];
export declare function provideFront(f: (kids: readonly unknown[]) => readonly unknown[]): void;
type Reach = {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
};
/** The reach of a view, from the runtime that holds the views (read at once: the object is its own). */
export declare function provideReach(f: (v: InteractionView) => Reach | null): void;
export declare function onGeometryMarked(f: () => void): void;
export declare function geometryMoved(): void;
export declare function pointerOff(v: InteractionView): boolean;
/** The view a real press at this point would reach — `hitAt` passing over views
 *  that take no presses, as the backends' input routing does. The checking
 *  tools ask this, so a press they refuse is one a person's would miss. */
export declare function pressAt(root: unknown, x: number, y: number): InteractionView | null;
/** The topmost visible view whose box contains the point — THE hit walk
 *  (hit-walk.ts), read over the views. Exported because it is also the
 *  language's own hit test (View.viewAt / View.containsPoint, view.ts): what an
 *  app computes about "what is under this point" and what the runtime computes
 *  for `hovered` must be the same answer, from the same code. */
export declare function leafAt(v: InteractionView, lx: number, ly: number, pierce?: boolean, trace?: HitNote[]): InteractionView | null;
/** The views a press at a point PRESSES: from where a real press goes (past
 *  views that take no presses — a row's own box over its controls) up through
 *  what holds it. The hover chain starts at the topmost view; this one at the
 *  press's target, so the control a finger is on shows pressed. */
export type Held = false | "all" | "press";
declare let heldBack: (leaf: InteractionView) => Held;
export declare function provideHeldBack(f: typeof heldBack): void;
/** The press under way was swallowed: until it is let go `app` presses nothing, nor, for "all", hovers. */
export declare function pressSwallowed(app: unknown, held: Held): void;
export declare function noteUserScroll(scroller: object, active: boolean): void;
export declare function noteFinger(app: unknown, phase: "down" | "up", x: number, y: number): void;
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
export declare function hitAt(root: unknown, x: number, y: number, pierce?: boolean, except?: unknown): InteractionView | null;
/** Does `view`'s own box contain this point, given in the root's CONTENT
 *  space (the language's root-space — what drag events carry)? Geometry only —
 *  occlusion is `hitAt`'s question — so a view can ask "is the pointer within
 *  me" without a tree walk. */
export declare function boxContains(view: InteractionView, x: number, y: number): boolean;
/** A point in the root's CONTENT space (the language's root-space) as `view`'s
 *  own local point. Walks down from the root accumulating the transform, so it
 *  honours exactly the scroll/scale/pivot/3D inversion the routed hit does.
 *  Content space in, so the ROOT's own scroll is already in the coordinates
 *  (frame = content − scroll); each descent then re-applies each level's
 *  terms. The one conversion every pointer event's local `x`/`y` comes from. */
export declare function rootToLocal(view: InteractionView, x: number, y: number): [number, number];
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
export declare function rootTransform(view: InteractionView, stopAt?: InteractionView | null): {
    scale: number;
    rotation: number;
    tx: number;
    ty: number;
    matrix: Affine;
};
/** A view's frame mapped into the OUTERMOST program's frame space: its own
 *  root's frame first, then on from that root through the island that hosts
 *  it (a hosted program's root frame is its island's frame), program by
 *  program. The panning of an oversized tenant inside its island's box is
 *  not counted. */
export declare function outerAffine(view: InteractionView): Affine;
/** The similarity from `from`'s frame to `to`'s, across the islands between
 *  their programs. */
export declare function transformBetween(from: InteractionView, to: InteractionView): {
    x: number;
    y: number;
    scale: number;
    rotation: number;
};
/** A view's origin in the ROOT'S FRAME space (viewport coordinates for a
 *  top-level app) — the composed transform of (0, 0). Shared for the same
 *  reason the walk is: the Inspector's highlight accumulated x/y by hand and
 *  was blind to every scroll regime. */
export declare function rootFrameOrigin(view: InteractionView): {
    x: number;
    y: number;
};
/** The root-frame AXIS-ALIGNED BOX of a local rect (default the view's whole
 *  frame, [0,width]×[0,height]) — the four corners through the composed
 *  transform, min/maxed. What every overlay that DRAWS a box must use: an
 *  origin from the walk paired with the LOCAL width/height boxes a scaled
 *  view at its unscaled size (the Inspector-highlight/tooltip/focus-ring
 *  defect this replaced, 2026-08-13). `stopAt` as in rootTransform. */
export declare function rootFrameBox(view: InteractionView, rect?: {
    x: number;
    y: number;
    w: number;
    h: number;
}, stopAt?: InteractionView | null): {
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
};
/** The tracked read behind `View.hovered`. */
/** The cells behind a view's `hovered` and `pressed` (a runtime that says whose cell each is: a list
 *  sharing a rule across its rows must see that one row's `hovered` is not another's). */
export declare function interactionCells(view: InteractionView): readonly [Cell, Cell];
export declare function readHovered(view: InteractionView): boolean;
/** The tracked read behind `View.pressed`. */
export declare function readPressed(view: InteractionView): boolean;
export {};
