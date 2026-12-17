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
import { affineFit, childHomography, unprojectChild, type Homography, type View3D } from "./projective.js";
import { leavesPlane, IDENTITY as IDENTITY_AFFINE, apply as applyAffine, boxThrough as boxThroughAffine, compose as composeAffine, fromParts as affineFromParts, invert as invertAffine, isIdentity as affineIsIdentity, rotationOf as affineRotationOf, scaleOf as affineScaleOf, type Affine } from "./affine.js";
import { walkHit, type HitAdapter, type HitAccept, type HitNote as WalkNote } from "./hit-walk.js";
import { insetLead, type Inset } from "./value.js";
import { diag } from "./errors.js";
import { pressLookWithheld, lastFingerAmbiguous, PRESS_LOOK_DELAY } from "./pointer-dispatch.js";

/** The parent's CONTENT ORIGIN on one axis — the leading inset every child's
 *  `x`/`y` is measured from (view.ts `padding`). 0, cheaply, for the view that
 *  never named one. */
function contentLead(v: InteractionView, axis: "x" | "y"): number {
  const p = v.padding;
  if (p === undefined || p === 0) return 0;
  return insetLead(p, axis);
}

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
export function traceHitAt(root: unknown, x: number, y: number, pierce = false): { hit: InteractionView | null; notes: HitNote[] } {
  const notes: HitNote[] = [];
  if (!isView(root)) return { hit: null, notes };
  return { hit: leafAt(root, x, y, pierce, notes), notes };
}

let isView: (n: unknown) => n is InteractionView = (_n): _n is InteractionView => false;

/** view.ts calls this once at module init — the injected instance test. */
export function initInteraction(test: (n: unknown) => n is InteractionView): void {
  isView = test;
}

interface Rec {
  hovered: boolean;
  pressed: boolean;
  hCell: Cell;
  pCell: Cell;
}

/** Everything one app's interaction owns, held ONLY through the WeakMap below —
 *  when an app instance is dropped (a torn-down island, a prewarm/crawl boot),
 *  its whole interaction island (driver constraint, recs, cells) goes with it.
 *  A module-global strong registry here once retained every booted tree and
 *  ran the prewarm sweep out of heap. */
interface AppInteraction {
  recs: Map<InteractionView, Rec>;
  press: { wasDown: boolean; chain: Set<InteractionView> };
  driver: Constraint;
  /** A run is booked for the settle's close (records arrived mid-settle). */
  booked: boolean;
  /** A finger's quick tap, held pressed a moment (noteFinger). */
  tap: { echo: Set<InteractionView> | null; ends: Cell; down: { x: number; y: number; at: number; chain: Set<InteractionView> } | null; timer: ReturnType<typeof setTimeout> | null };
}

const APPS = new WeakMap<InteractionApp, AppInteraction>();
/** Reads on a not-yet-attached view (no root) park here and migrate on the
 *  first read after attach. Weak: a discarded detached view carries its rec away. */
const ORPHANS = new WeakMap<InteractionView, Rec>();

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
function localAffine(v: InteractionView): Affine {
  const w = v as InteractionView & { scaleX?: number; scaleY?: number; skewX?: number; skewY?: number };
  return affineFromParts({ scale: v.scale, scaleX: w.scaleX ?? 1, scaleY: w.scaleY ?? 1, rotation: v.rotation,
    skewX: w.skewX ?? 0, skewY: w.skewY ?? 0, pivotX: v.pivotX, pivotY: v.pivotY });
}

/** The homography of a child that leaves its plane (rotateX/rotateY/translateZ),
 *  local → parent, or null for one that stays in it. */
function homographyOf(parent: InteractionView | null, c: InteractionView): Homography | null {
  return leavesPlane(c as unknown as View3D) ? childHomography(parent as unknown as View3D | null, c as unknown as View3D, () => localAffine(c)) : null;
}

function toChildLocal(v: InteractionView, c: InteractionView, lx: number, ly: number): [number, number] {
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
  if (h3 !== null) return unprojectChild(h3, c as unknown as View3D, lx, ly);
  let cx = lx - c.x;
  let cy = ly - c.y;
  // the view's own paint transform, inverted — ONE matrix for scale, per-axis
  // scale, skew and rotation about the pivot (affine.ts; graphics-pass.md §5)
  const m = localAffine(c);
  if (!affineIsIdentity(m)) [cx, cy] = applyAffine(invertAffine(m), cx, cy);
  return [cx, cy];
}

/** The views as the hit walk reads them (hit-walk.ts). A shape or rounded clip
 *  is tested exactly where the view's renderer can (its surface's
 *  `insideClip`), as its box otherwise. All attribute reads here run inside the
 *  driver's tracked compute — they ARE the dependencies. */
/** The view a view PAINTS in (planes.md §3.1): its `paintsIn` when that is not
 *  its parent, else its parent. Paint, hit and root geometry follow it. */
export function paintParentOf(v: InteractionView): InteractionView | null {
  const p = (v as { paintsIn?: unknown }).paintsIn;
  if (isView(p) && p !== v.parent) return p;
  return isView(v.parent) ? v.parent : null;
}

/** Does `a` paint above `b` — later along the paint tree, where their paths from
 *  the root part? null when they share no root (one in a hosted program). */
export function paintsAbove(a: InteractionView, b: InteractionView): boolean | null {
  const path = (v: InteractionView): InteractionView[] => {
    const out: InteractionView[] = [];
    for (let n: InteractionView | null = v; n !== null; n = paintParentOf(n)) out.unshift(n);
    return out;
  };
  const pa = path(a), pb = path(b);
  if (pa[0] !== pb[0]) return null;
  let i = 0;
  while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
  if (i === pa.length || i === pb.length) return pa.length > pb.length;   // one holds the other: the inner paints on top
  const kids = paintChildren(pa[i - 1]);
  return kids.indexOf(pa[i]) > kids.indexOf(pb[i]);
}

/** What paints above `v`'s layer: at each level of the paint tree from the layer
 *  `v` paints in out to its root, the views painted after its branch — a toast's
 *  notice layer over a sheet's overlay layer. What an open modal leaves live
 *  (semantics, focus); beside it, in its own layer, is what it blocks. */
export function paintedAbove(v: InteractionView): InteractionView[] {
  const out: InteractionView[] = [];
  // a view, and the views painting in it or in anything it holds that are
  // declared elsewhere (a layer's guests): a walk of its children never meets them
  const within = (k: InteractionView): boolean => out.some((o) => { for (let n: unknown = k; isView(n); n = (n as InteractionView).parent) if (n === o) return true; return false; });
  const take = (k: InteractionView): void => {
    if (!within(k)) out.push(k);
    const guests = (k as { $paintGuests?: InteractionView[] }).$paintGuests ?? [];
    for (const g of guests) take(g);
    for (const c of k.children) if (isView(c)) takeGuests(c);
  };
  const takeGuests = (k: InteractionView): void => {
    for (const g of (k as { $paintGuests?: InteractionView[] }).$paintGuests ?? []) take(g);
    for (const c of k.children) if (isView(c)) takeGuests(c);
  };
  // from the layer above the modal's own out: beside it, in its own layer, is
  // what it blocks, whichever was written first
  const own = paintParentOf(v);
  for (let at: InteractionView | null = own, p = own !== null ? paintParentOf(own) : null; at !== null && p !== null; at = p, p = paintParentOf(p)) {
    const kids = paintChildren(p);
    for (let i = kids.indexOf(at) + 1; i > 0 && i < kids.length; i++) { const k = kids[i]; if (isView(k)) take(k); }
  }
  // only its own program's: a hosted program's dialog paints in its host's
  // window layer, and the host's views above that are not the dialog's
  const home = programOf(v);
  return out.filter((k) => programOf(k) === home);
}

/** The root of the program a view is declared in. */
function programOf(v: InteractionView): unknown {
  let n: unknown = v;
  while (isView(n) && isView((n as InteractionView).parent)) n = (n as InteractionView).parent;
  return n;
}

/** A view's children as painted: its own, less those that paint elsewhere,
 *  then the views painting in it though declared elsewhere, in entry order. */
function paintChildren(v: InteractionView): readonly unknown[] {
  const own = v.children;
  const guests = (v as { $paintGuests?: InteractionView[] }).$paintGuests;
  const away = (c: unknown): boolean => isView(c) && (c as { $paintsElsewhere?: () => boolean }).$paintsElsewhere?.() === true;
  let out: readonly unknown[] = own.some(away) ? own.filter((c) => !away(c)) : own;
  if (guests !== undefined && guests.length > 0) out = out.concat(guests);
  return out;
}

// REACH: the box, in a view's own frame, holding everything its subtree could
// answer a hit with — its own box, joined with each child's reach carried into
// it, where the view lets its children's hits past its own edge (not a
// scroller's, not past a clip but for children that ignore it). The hit walk
// passes over a child whose reach misses the point, so a walk costs about the
// tree's depth: over Pagemap's flatplan, a viewAt visited about 7,700 views.
//
// Kept per view and worked out lazily, UNTRACKED, once after any geometry
// changed (`markGeometry`, from the pushes of every box, place, transform,
// scroll and clip attribute, and from a child list changing). A walk reads one
// cell, GEOMETRY, in its stead — so a rule that walks (`hovered`, `viewAt` in a
// `{ }`) re-runs when anything moved, as it did when it read every view's
// geometry, and no longer reads them all.
type Reach = { x0: number; y0: number; x1: number; y1: number };
const GEOMETRY = new Cell();
let geoDirty = true, geoGen = 0;
const REACH = new WeakMap<InteractionView, { gen: number; r: Reach | null; ver: number }>();
let reachVer = 0;
// A child's reach carried into its parent's frame — the box its parent joins — kept with the child's
// reach version and the parent's content origin it was carried from: worked out again only when the
// child's own reach was (its place, size, transform or subtree marks it) or the parent's inset moved,
// so a view whose child moved joins its other children's boxes as they were.
const CARRIED = new WeakMap<InteractionView, { ver: number; ox: number; oy: number; box: Reach | null }>();
function carried(c: InteractionView, leadX: number, leadY: number): Reach | null {
  const cr = reachOf(c);
  const ver = REACH.get(c)!.ver;
  const e = CARRIED.get(c);
  if (e !== undefined && e.ver === ver && e.ox === leadX && e.oy === leadY) return e.box;
  let box: Reach | null = null;
  if (cr !== null) {
    if (leavesPlane(c as unknown as View3D) || !Number.isFinite(cr.x0 + cr.x1 + cr.y0 + cr.y1)) box = UNBOUNDED;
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
const UNBOUNDED: Reach = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity };

/** Some view's box, place, transform, scroll, clip or children changed: every reach is stale.
 *  Given the view that changed (`view`), only its reach and its ancestors' are — a view moving
 *  changes what its ancestors hold, nothing else — so a walk while something animates recomputes one
 *  chain, not the tree. `null`: nothing's reach changed (a scroller's offset: its reach is its frame),
 *  but a walk's answer may have — the walk is run again. */
// (weak: a view discarded while marked is not kept by being marked — a strong set held every one
// until the next whole-tree reset)
let STALE = new WeakSet<InteractionView>();
export function markGeometry(view?: InteractionView | null): void {
  if (view === undefined) geoAll = true;
  else if (view !== null) for (let n: unknown = view; isView(n); n = (n as InteractionView).parent) STALE.add(n as InteractionView);
  if (geoDirty) return;
  geoDirty = true;
  GEOMETRY.changed();
}
let geoAll = false;

function reachOf(v: InteractionView): Reach | null {
  const m = REACH.get(v);
  if (m !== undefined && m.gen === geoGen && !STALE.has(v)) return m.r;
  STALE.delete(v);
  let r: Reach | null = null;
  if (v.visible) {
    const w = v.width, h = v.height;
    r = { x0: Math.min(0, w), y0: Math.min(0, h), x1: Math.max(0, w), y1: Math.max(0, h) };
    // a scroller answers only inside its frame; a clip only inside its box, but
    // for the children that ignore it
    const scroller = v.scrolls !== "none";
    const clips = VIEWS.clips(v);
    const leadX = contentLead(v, "x"), leadY = contentLead(v, "y");
    for (const c of paintChildren(v)) {
      if (!isView(c)) continue;
      if (scroller || (clips && !c.ignoreClip)) continue;
      const b = carried(c, leadX, leadY);
      if (b === null) continue;
      if (b === UNBOUNDED) { r = UNBOUNDED; break; }
      r.x0 = Math.min(r.x0, b.x0); r.y0 = Math.min(r.y0, b.y0);
      r.x1 = Math.max(r.x1, b.x1); r.y1 = Math.max(r.y1, b.y1);
    }
  }
  REACH.set(v, { gen: geoGen, r, ver: ++reachVer });
  return r;
}

const VIEWS: HitAdapter<InteractionView> = {
  reach: (v) => {
    GEOMETRY.track();
    if (geoDirty) { geoDirty = false; if (geoAll) { geoAll = false; geoGen++; STALE = new WeakSet(); } }
    return untracked(() => reachOf(v));
  },
  isNode: (c): c is InteractionView => isView(c),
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
    const r = (v as { $insideClip?: (x: number, y: number) => boolean | null }).$insideClip?.(lx, ly);
    if (r != null) return r;
    const s = (v as { $surface?: { insideClip?: (x: number, y: number) => boolean } }).$surface;
    return typeof s?.insideClip === "function" ? s.insideClip(lx, ly) : lx >= 0 && ly >= 0 && lx < v.width && ly < v.height;
  },
  toChild: (v, c, lx, ly) => toChildLocal(v, c, lx, ly),
};

// `pointerEvents = "none"` switches a view and everything inside it off for the
// pointer; a view below it that says `"auto"` switches its own part back on —
// the nearest authored value decides, as CSS's inherited `pointer-events` does
// (dom-backend reads it the same way). The Inspector's picker (`pierce`) wants
// what you can SEE, so it ignores the gate.
export function pointerOff(v: InteractionView): boolean {
  for (let u: InteractionView | null = v; u != null; u = u.parent as InteractionView | null) if (u.pointerEvents !== "" && u.pointerEvents !== undefined) return u.pointerEvents === "none";
  return false;
}
const POINTABLE: HitAccept<InteractionView> = (v) =>
  pointerOff(v) ? diag`skipped — pointerEvents = "none" here or above it` : null;
const ANY: HitAccept<InteractionView> = () => null;
// What a PRESS reaches: past views that declared no interest in the pointer —
// no handler, tip, link or scroll axis — to what is beneath, as the backends
// route a real press (dom-backend's sink walk, scene-walk's). The root always
// answers, so a press on nothing is the app's.
const PRESSABLE: HitAccept<InteractionView> = (v) => {
  const gate = POINTABLE(v);
  if (gate !== null) return gate;
  const takes = (v as { $takesPointer?: () => boolean }).$takesPointer;
  return v.parent == null || typeof takes !== "function" || takes.call(v) ? null : diag`skipped — it takes no presses (no handler, link, tip or scroll axis)`;
};

/** The view a real press at this point would reach — `hitAt` passing over views
 *  that take no presses, as the backends' input routing does. The checking
 *  tools ask this, so a press they refuse is one a person's would miss. */
export function pressAt(root: unknown, x: number, y: number): InteractionView | null {
  return isView(root) ? walkHit(root, x, y, VIEWS, PRESSABLE) : null;
}

/** The topmost visible view whose box contains the point — THE hit walk
 *  (hit-walk.ts), read over the views. Exported because it is also the
 *  language's own hit test (View.viewAt / View.containsPoint, view.ts): what an
 *  app computes about "what is under this point" and what the runtime computes
 *  for `hovered` must be the same answer, from the same code. */
export function leafAt(v: InteractionView, lx: number, ly: number, pierce = false, trace?: HitNote[]): InteractionView | null {
  return walkHit(v, lx, ly, VIEWS, pierce ? ANY : POINTABLE, trace);
}

/** The views a press at a point PRESSES: from where a real press goes (past
 *  views that take no presses — a row's own box over its controls) up through
 *  what holds it. The hover chain starts at the topmost view; this one at the
 *  press's target, so the control a finger is on shows pressed. */
function pressChainAt(app: InteractionApp, x: number, y: number): Set<InteractionView> {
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

function chainAt(app: InteractionApp, x: number, y: number): Set<InteractionView> {
  const chain = new Set<InteractionView>();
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
const USER_SCROLLS = new Set<object>();
const USER_SCROLL = new Cell();
export function noteUserScroll(scroller: object, active: boolean): void {
  const was = USER_SCROLLS.size > 0;
  if (active) USER_SCROLLS.add(scroller); else USER_SCROLLS.delete(scroller);
  if ((USER_SCROLLS.size > 0) !== was) USER_SCROLL.changed();
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** A FINGER'S TAP IS SEEN. A tap lifts within a frame or two of landing —
 *  often inside one settle, so the press never reaches `pressed` at all — and a
 *  control's pressed look was never on screen: a mouse holds a button down, a
 *  finger does not. Told of each finger's down and lift as the events arrive
 *  (boot.ts), the views a quick tap pressed stay pressed until MIN_PRESS has
 *  gone by since it landed. A press that moved — a scroll took it — does not. */
const MIN_PRESS = 120;
export function noteFinger(app: unknown, phase: "down" | "up", x: number, y: number): void {
  if (!isView(app)) return;
  const st = ensureApp(app as InteractionApp), t = st.tap;
  if (phase === "down") { t.down = { x, y, at: now(), chain: pressChainAt(app as InteractionApp, x, y) }; return; }
  const d = t.down;
  t.down = null;
  if (d === null) return;
  const held = now() - d.at;
  if (Math.hypot(x - d.x, y - d.y) > 12) return;
  // a finger something could have scrolled had its look withheld until a still
  // moment (pointer-dispatch.ts): a tap lifting before then shows it now, as
  // iOS shows a button's highlight on the tap
  const withheld = lastFingerAmbiguous() && held < PRESS_LOOK_DELAY;
  if (!withheld && held >= MIN_PRESS) return;
  const keep = withheld ? MIN_PRESS : MIN_PRESS - held;
  if (t.timer !== null) clearTimeout(t.timer);
  t.echo = d.chain;
  t.ends.changed();
  t.timer = setTimeout(() => { t.timer = null; t.echo = null; t.ends.changed(); }, keep);
}

function ensureApp(app: InteractionApp): AppInteraction {
  let state = APPS.get(app);
  if (state !== undefined) return state;
  // The press chain is a SNAPSHOT at the down edge; cleared on release.
  const press = { wasDown: false, chain: new Set<InteractionView>() };
  const tap = { echo: null as Set<InteractionView> | null, ends: new Cell(), down: null as { x: number; y: number; at: number; chain: Set<InteractionView> } | null, timer: null as ReturnType<typeof setTimeout> | null };
  const recs = new Map<InteractionView, Rec>();
  let last: { x: number; y: number; down: boolean; hovering: boolean; result: { chain: Set<InteractionView>; down: boolean; hovering: boolean } } | null = null;
  // the views whose record is true now (hovered or pressed): the next run's starting set
  const lit = new Set<InteractionView>();
  let runs = 0;
  const driver = new Constraint(
    "App.$interaction",
    () => {
      USER_SCROLL.track();
      tap.ends.track();
      // a finger that may be starting a scroll presses nothing visibly yet
      const withheld = pressLookWithheld();
      const x = app.pointerX;
      const y = app.pointerY;
      const down = app.pointerDown;
      const hovering = app.pointerHovering;
      // a scroll in progress under a resting pointer: hover holds (above)
      if (USER_SCROLLS.size > 0 && last !== null && last.x === x && last.y === y && last.down === down && last.hovering === hovering) return last.result;
      // the walk depends on GEOMETRY alone — every box, place, transform, scroll, clip and child list
      // that could move what is under the point marks it (markGeometry) — so its many reads are not
      // each a dependency of this rule
      GEOMETRY.track();
      const chain = hovering ? untracked(() => chainAt(app, x, y)) : new Set<InteractionView>();
      if (down && !press.wasDown) press.chain = untracked(() => pressChainAt(app, x, y));
      if (!down) press.chain.clear();
      press.wasDown = down;
      // a mouse press releases when dragged off what it pressed — judged by the
      // press chain at the pointer, so a row's box over the control is not "off"
      const under = down && hovering && press.chain.size > 0 ? untracked(() => pressChainAt(app, x, y)) : null;
      const result = { chain, down: down && !withheld, hovering, under };
      last = { x, y, down, hovering, result };
      return result;
    },
    (v: unknown) => {
      const { chain, down, hovering, under } = v as { chain: Set<InteractionView>; down: boolean; hovering: boolean; under: Set<InteractionView> | null };
      const settle = (view: InteractionView, rec: Rec): void => {
        const h = chain.has(view);
        // A mouse press releases when dragged off the chain (platform rule);
        // a touch press (no hover chain) holds while the pointer is down.
        const p = (down && press.chain.has(view) && (hovering ? (under ?? chain).has(view) : true)) || (tap.echo !== null && tap.echo.has(view));
        if (h !== rec.hovered) { rec.hovered = h; rec.hCell.changed(); }
        if (p !== rec.pressed) { rec.pressed = p; rec.pCell.changed(); }
        if (h || p) lit.add(view);
      };
      // (only what can have changed: what was hovered or pressed, and what is now — every other
      // view's record is false and stays so; the whole set now and then, which also lets go of views
      // no longer in a tree. A run while something animates is one per settle, and a page holds
      // hundreds of views that read hovered.)
      if (++runs % 256 === 0) {
        lit.clear();
        for (const [view, rec] of recs) {
          if (view.parent === null && (view as unknown) !== (app as unknown)) { recs.delete(view); continue; }
          settle(view, rec);
        }
        return;
      }
      const touch = new Set<InteractionView>(lit);
      lit.clear();
      for (const x of chain) touch.add(x);
      for (const x of press.chain) touch.add(x);
      if (under !== null) for (const x of under) touch.add(x);
      if (tap.echo !== null) for (const x of tap.echo) touch.add(x);
      for (const view of touch) { const rec = recs.get(view); if (rec !== undefined) settle(view, rec); }
    }
  );
  state = { recs, press, driver, booked: false, tap };
  APPS.set(app, state);
  // the driver leaves with its App: it reads the module's scroll cell, which
  // would otherwise hold it, and through it the discarded program, for good
  onDiscard(app as unknown as object, () => {
    APPS.delete(app);
    driver.dispose();
    if (tap.timer !== null) clearTimeout(tap.timer);
    tap.ends.free();
  });
  return state;
}

function recOf(view: InteractionView): Rec {
  const root = view.$root;
  if (root !== null && root !== undefined && isView(root)) {
    const state = ensureApp(root as InteractionApp);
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
      onDiscard(view as unknown as object, () => { if (st.recs.get(view) === rec) st.recs.delete(view); rec.hCell.free(); rec.pCell.free(); });
      // The record must reflect the CURRENT chain before anything is drawn —
      // the driver re-runs, sees the new record, and lands its truth. Records
      // arriving inside a settle (a list building rows) share ONE run at its
      // close — the hit walk is the whole tree, and one per row was the cost
      // of every row a scroll builds; outside a settle the run is immediate.
      if (!isSettling()) state.driver.run();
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
export function hitAt(root: unknown, x: number, y: number, pierce = false, except: unknown = null): InteractionView | null {
  if (!isView(root)) return null;
  if (except === null || except === undefined) return leafAt(root, x, y, pierce);
  const past: HitAdapter<InteractionView> = { ...VIEWS, visible: (n) => n !== except && VIEWS.visible(n) };
  return walkHit(root, x, y, past, pierce ? ANY : POINTABLE);
}

/** Does `view`'s own box contain this point, given in the root's CONTENT
 *  space (the language's root-space — what drag events carry)? Geometry only —
 *  occlusion is `hitAt`'s question — so a view can ask "is the pointer within
 *  me" without a tree walk. */
export function boxContains(view: InteractionView, x: number, y: number): boolean {
  const [lx, ly] = rootToLocal(view, x, y);
  return lx >= 0 && ly >= 0 && lx <= view.width && ly <= view.height;
}

/** A point in the root's CONTENT space (the language's root-space) as `view`'s
 *  own local point. Walks down from the root accumulating the transform, so it
 *  honours exactly the scroll/scale/pivot/3D inversion the routed hit does.
 *  Content space in, so the ROOT's own scroll is already in the coordinates
 *  (frame = content − scroll); each descent then re-applies each level's
 *  terms. The one conversion every pointer event's local `x`/`y` comes from. */
export function rootToLocal(view: InteractionView, x: number, y: number): [number, number] {
  const chain: InteractionView[] = [];
  for (let n: unknown = view; isView(n); n = n.parent) chain.push(n);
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
export function rootTransform(
  view: InteractionView,
  stopAt: InteractionView | null = null
): { scale: number; rotation: number; tx: number; ty: number; matrix: Affine } {
  // the composed matrix, local → root: lift through each ancestor's own
  // transform (about its pivot), then its position, then its parent's scroll
  let m: Affine = IDENTITY_AFFINE;
  for (let n: InteractionView | null = view; n !== null && n !== stopAt; ) {
    const p: InteractionView | null = paintParentOf(n);
    const h3 = homographyOf(p, n);
    if (h3 !== null) {
      // a 3D view lifts by the affine that agrees with its projection at the
      // box's corners — the similarity-shaped reading of a projective map
      m = composeAffine(affineFit(h3, n.width, n.height), m);
    } else {
      const own = localAffine(n);
      if (!affineIsIdentity(own)) m = composeAffine(own, m);
      m = composeAffine([1, 0, 0, 1, n.x, n.y], m);
    }
    if (p === stopAt) break;   // content space: the boundary's own scroll — and its own inset — are not crossed
    // the parent's content origin, lifting n's box out of the content box and
    // into the parent's own (toChildLocal's term 1½, run forwards)
    if (p !== null) {
      const lx = contentLead(p, "x");
      const ly = contentLead(p, "y");
      if (lx !== 0 || ly !== 0) m = composeAffine([1, 0, 0, 1, lx, ly], m);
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
export function outerAffine(view: InteractionView): Affine {
  let m = rootTransform(view).matrix;
  let r: InteractionView = view;
  for (let p = paintParentOf(r); p !== null; p = paintParentOf(r)) r = p;
  for (let island = hostIslandOf(r); island !== null; ) {
    m = composeAffine(rootTransform(island).matrix, m);
    let ir: InteractionView = island;
    for (let p = paintParentOf(ir); p !== null; p = paintParentOf(ir)) ir = p;
    island = hostIslandOf(ir);
  }
  return m;
}

function hostIslandOf(root: InteractionView): InteractionView | null {
  const h = (root as { $hostIsland?: unknown }).$hostIsland;
  return isView(h) ? h : null;
}

/** The similarity from `from`'s frame to `to`'s, across the islands between
 *  their programs. */
export function transformBetween(from: InteractionView, to: InteractionView): { x: number; y: number; scale: number; rotation: number } {
  const m = composeAffine(invertAffine(outerAffine(to)), outerAffine(from));
  return { x: m[4], y: m[5], scale: affineScaleOf(m), rotation: affineRotationOf(m) };
}

/** A view's origin in the ROOT'S FRAME space (viewport coordinates for a
 *  top-level app) — the composed transform of (0, 0). Shared for the same
 *  reason the walk is: the Inspector's highlight accumulated x/y by hand and
 *  was blind to every scroll regime. */
export function rootFrameOrigin(view: InteractionView): { x: number; y: number } {
  const t = rootTransform(view);
  return { x: t.tx, y: t.ty };
}

/** The root-frame AXIS-ALIGNED BOX of a local rect (default the view's whole
 *  frame, [0,width]×[0,height]) — the four corners through the composed
 *  transform, min/maxed. What every overlay that DRAWS a box must use: an
 *  origin from the walk paired with the LOCAL width/height boxes a scaled
 *  view at its unscaled size (the Inspector-highlight/tooltip/focus-ring
 *  defect this replaced, 2026-08-13). `stopAt` as in rootTransform. */
export function rootFrameBox(
  view: InteractionView,
  rect?: { x: number; y: number; w: number; h: number },
  stopAt: InteractionView | null = null
): { x: number; y: number; width: number; height: number; scale: number } {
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
export function interactionCells(view: InteractionView): readonly [Cell, Cell] {
  const r = recOf(view);
  return [r.hCell, r.pCell];
}

export function readHovered(view: InteractionView): boolean {
  const r = recOf(view);
  r.hCell.track();
  return r.hovered;
}

/** The tracked read behind `View.pressed`. */
export function readPressed(view: InteractionView): boolean {
  const r = recOf(view);
  r.pCell.track();
  return r.pressed;
}
