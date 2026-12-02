// View — a Node with visual incarnation. It owns its geometry and appearance
// as reactive attributes (the same visual set the language reference gives
// View — x, y, width, height, backgroundColor, visible, opacity, language §6 —
// plus the R3 `clip` shape and the optional draw method).
//
// Since R4 every attribute is live: the fields are `declare`d and their
// accessors installed by defineAttributes below, so a bare read is a tracked
// read and a bare write stores, pushes exactly its own Surface call, and
// wakes exactly its dependents (attributes.ts has the full story). Before
// attach the pushes are no-ops (`surface` is null) and attach's flush sends
// the full state once — literals cost no reactive machinery at all.

import { Node, onDiscard, runRetire, authoredName, provideCursorRead, provideCursorWrite } from "./node.js";
import { noteFailure } from "./metric-sources.js";
import { diag, DeclareError } from "./errors.js";

/** Whether a view has been built (its init fired) — instantiate.ts supplies it,
 *  for the one attribute that may be written only while a view is built. */
let builtProbe: (v: View) => boolean = () => false;
export function provideBuiltProbe(p: (v: View) => boolean): void { builtProbe = p; }
/** accessibilityRole's push: a role is fixed for the view's life — written while
 *  it is built (its class's, then its use site's), never after (accessibility.md §3.2). */
/** The platform's annotator (semantics-dom.ts on the DOM renderer): handed each
 *  view with a role, or a name, as it attaches. None until a host installs one. */
let annotator: ((v: View) => void) | null = null;
export function provideAnnotator(a: (v: View) => void): void { annotator = a; }
export const ROLE_LOCK = (v: View): void => {
  if (builtProbe(v)) throw new DeclareError(`${nodeLabel(v)}.accessibilityRole is fixed for the view's life — it is set where the view is declared or created, never written afterwards. A view whose role would change is two views (or two classes, picked by classFor).`);
};
import { backdropEqual, fillEqual, filterList, filtersEqual, insetIsZero, insetLead, insetSides, isMaskGradient, shadowEqual, strokeEqual, type Backdrop, type BoxStroke, type Fill, type FilterValue, type Inset, type Mask, type Radius, type Shadow } from "./value.js";
import { PINCH_TYPES, POINTER_TYPES, TOUCH_TYPES, allowedRef, type InputSink, type InputWants, type RenderBackend, type Surface } from "./backend.js";
import { Tooltips } from "./tooltips.js";
import { installScrollAnchor, noteScrollRequest, dropWaitingScroll } from "./scroll-anchor.js";
import { dragMoved, dragEnded, dragStarted, dragDeltas } from "./drag-autoscroll.js";

// Imperative creation's injection seam (instantiate.ts provides; the cycle
// view→instantiate is broken the same way focus.ts's discard hook is).
type ViewCreator = (root: View, tag: string, parent: View, props?: Record<string, unknown>) => View;
let viewCreator: ViewCreator | null = null;
export function provideViewCreator(fn: ViewCreator): void {
  viewCreator = fn;
}

/** The PROGRAM'S CLASS TABLE, as rich text's inline views need it (rich-text.ts):
 *  which names a tag in flowing content may claim, what each attribute's
 *  declared type is, and how to make one. The same injection seam as the view
 *  creator above, and for the same reason — the rich-text engine must not import
 *  the instantiator. A tree not built from a program has no table, and an inline
 *  view then never resolves (a tag stays plain text).
 *
 *  Small on purpose: the mechanism that RESOLVES a tag, converts its attributes
 *  and reconciles the views lives with rich text, which only ships when a program
 *  uses Markdown/HTMLText. What has to live in always-shipped code is just this
 *  lookup. */
export interface InlineViewHost {
  /** Is `name` a VIEW class this program declares? Exact, case-sensitive — and
   *  only the program's own classes, never a built-in tag. */
  declares(name: string): boolean;
  /** The name of the program class `value` is (a class written as a value —
   *  `tagViews = { { Chip: Chip } }`), or null when it is none of them. */
  nameOf(value: unknown): string | null;
  /** The declared type of attribute `name` on class `cls` (an AttrType from
   *  value.ts), or null when the class has no such attribute. */
  attrType(cls: string, name: string): AttrType | null;
  /** Is `cls.name` a read-only slot — computed from its declaration, never
   *  assignable? A tag that names one is refused (through the rich text's
   *  `unsupported` policy) instead of throwing from the setter mid-render. */
  readOnly(cls: string, name: string): boolean;
  /** Make one instance of `cls` under `parent`: a full citizen (bindings
   *  installed, `onInit` fired, discard reachable), with `attrs` — the tag's
   *  attributes, as literals — joining the instantiation as THE USE-SITE LAYER
   *  of the ordinary attribute merge, so a tag attribute beats a class body's
   *  set of the same slot (literal or `{ }` constraint) and only the winner
   *  installs. `provides` lands BEFORE the instance attaches — which is what
   *  lets its body inherit the surrounding run's text face. */
  create(parent: View, cls: string, attrs: readonly Attr[], provides: Record<string, unknown>): View;
}
let inlineHost: ((root: Node) => InlineViewHost | null) | null = null;
export function provideInlineViewHost(fn: (root: Node) => InlineViewHost | null): void {
  inlineHost = fn;
}
/** The class table for the program `v` belongs to, or null (no program). */
export function inlineViewHost(v: View): InlineViewHost | null {
  return inlineHost === null ? null : inlineHost(v.$root);
}
import { record, type DrawContext, type DisplayList } from "./draw.js";
import { sharedClock } from "./animate.js";
import { modifiersNow } from "./modifiers.js";
import { Cell, Constraint, afterSettle, isSettling, isTracking, kernel, kernelLoaded, noteEffect, noteOrigin, profileHook } from "./reactive.js";
import { setChangeDispatcher, trackNode } from "./change-event.js";
import { boxThrough, fromParts, isIdentity as isIdentityAffine, leavesPlane, type Affine } from "./affine.js";
import { footprint3D, spec3DOf } from "./projective.js";
import { inPointer } from "./pointer-dispatch.js";
import { noteContentRead } from "./size-probe.js";
import { initInteraction, markGeometry, noteUserScroll, readHovered, readPressed, hitAt, boxContains, rootFrameOrigin, rootFrameBox, rootTransform, rootToLocal, transformBetween, type InteractionView } from "./interaction.js";
import { afterPush, bindDerived, blockOf, defineAttributes, disposeBindings, freeCells, isSet, localProvision, own, ownerOf, percentOwned, release, setBound, slotCellOf, slotIndex } from "./attributes.js";
import { type AttrType } from "./value.js";
import { hostValuesFor, type BoundaryValues } from "./boundary.js";
import { armVisibility, reattachVisibility, retireVisibility } from "./visibility.js";
import { judgeNegativeSizes, noteNegativeSize } from "./size-report.js";
import { handlerName } from "./handlers.js";
import { splitPath, type PathSeg } from "./path-plan.js";
import { selectValue } from "./select.js";
import type { Attr, LinkTarget } from "./parser.js";
import { rowPlace, standOnPlace, type Cursor } from "./data.js";
import { noteOverlay } from "./outside.js";
import { DeferredSurface, isDeferred } from "./deferred-surface.js";
import { declareName } from "./declare-name.js";

/** What a layout strategy is to the View — the whole protocol: begin
 *  arranging this view (get back the undo), and re-arrange when the CHILDREN
 *  THEMSELVES change (R8: replication inserts/removes/reorders — a strategy
 *  captures the children at install, so tree mutation re-arms it through
 *  childrenMutated below). Defined here (not layout.ts) so the `layout`
 *  slot's pusher needs no import of the strategies — the dependency points
 *  one way, layout.ts → view.ts, like the backends'. */
export interface LayoutStrategy {
  attachTo(view: View): () => void;
  rearm(): void;
  /** A kernel-placed stack stops writing at once (its child list changed inside a settle). */
  $retireNative?(): void;
}

// view → the installed strategy's detach. Module-private bookkeeping rather
// than a View field: only the pusher below touches it, and a layout-free
// view (the common case) carries nothing.
const INSTALLED = new WeakMap<View, () => void>();
/** The layout each view arranges with — torn down with the view (below). */
const LAYOUT_NODE = new WeakMap<View, Node>();

// Teardown registration (onDiscard) moved to node.ts (2026-07-13): a plain
// Node can host a `<-` subscription, so the registry lives at the base.
// Re-exported here so existing importers keep their path.
export { onDiscard } from "./node.js";

// Views whose replicated content is currently WINDOWED (replicate.ts marks
// and unmarks). Lives here so view.ts needs no import of the replicator (the
// dependency runs the other way).
const WINDOWED_BLOCKS = new WeakSet<View>();
// …and the cell behind the app-language read, so a constraint on `virtualized`
// re-runs when a block engages or disengages — which it now can, since the
// policy itself takes a constraint.
const WINDOWED_CELLS = new WeakMap<View, Cell>();
const windowedCell = (v: View): Cell => {
  let c = WINDOWED_CELLS.get(v);
  if (c === undefined) WINDOWED_CELLS.set(v, (c = new Cell()));
  return c;
};

/** Is this view's replicated content currently windowed? The UNTRACKED read,
 *  for the layout kernel (its pass suspends while windowing owns placement)
 *  and other internals that must not subscribe. */
export function isWindowedBlock(v: View): boolean {
  return WINDOWED_BLOCKS.has(v);
}
/** The tracked read behind `View.virtualized`. */
export function readVirtualized(v: View): boolean {
  windowedCell(v).track();
  return WINDOWED_BLOCKS.has(v);
}
export function markWindowedBlock(v: View, on: boolean): void {
  const was = WINDOWED_BLOCKS.has(v);
  if (on) WINDOWED_BLOCKS.add(v);
  else WINDOWED_BLOCKS.delete(v);
  if (was !== on) {
    windowedCell(v).changed();
    // a native stack writes its children's positions itself; once windowing
    // places them, the layout re-installs on its own pass, which yields to it
    const L = v.layout as unknown as { $native?: boolean; rearm?: () => void } | null;
    if (on && L?.$native === true) L.rearm?.();
  }
}

// A replicated view's place in the array it presents (replicate.ts sets it
// with the cursor): the index within that array — a group's own array for a
// grouped list, the logical index under virtualize. -1 on a view no
// replication made.
interface RowPlace { index: number; cell: Cell }
const ROW_PLACES = new WeakMap<View, RowPlace>();
/** The in-view range of a view's replication (replicate.ts supplies it). */
let visibleRows: (v: View) => { first: number; last: number } = () => ({ first: -1, last: -1 });
export function provideVisibleRows(fn: (v: View) => { first: number; last: number }): void { visibleRows = fn; }

/** Did a replication make this view (one of its rows)? Untracked. */
export function isReplica(v: View): boolean { return ROW_PLACES.has(v); }

/** The tracked read behind `View.rowIndex`. */
export function readRowIndex(v: View): number {
  const p = ROW_PLACES.get(v);
  if (p === undefined) return -1;
  p.cell.track();
  return p.index;
}
export function setRowIndex(v: View, index: number): void {
  const p = ROW_PLACES.get(v);
  if (p === undefined) {
    const place = { index, cell: new Cell() };
    ROW_PLACES.set(v, place);
    onDiscard(v, () => { place.cell.free(); ROW_PLACES.delete(v); });   // its kernel cell goes with the row
  }
  else if (p.index !== index) { p.index = index; p.cell.changed(); }
}

/** The views painting somewhere other than their parent (planes.md §3.1). */
const PAINTING_ELSEWHERE = new Set<View>();

/** A hosted program is leaving (its island unlinks): every view of it painting
 *  in another view — a menu open in its host's window — leaves that view's
 *  listing and comes home, so nothing of the program stays in the host. */
export function withdrawPaintGuests(root: View): void {
  for (const v of [...PAINTING_ELSEWHERE]) {
    let r: View = v;
    while (r.parent instanceof View) r = r.parent;
    if (r !== root) continue;
    const at = v.$guestOf;
    if (at !== null) { const i = at.$paintGuests.indexOf(v); if (i >= 0) at.$paintGuests.splice(i, 1); }
    v.$guestOf = null;
    PAINTING_ELSEWHERE.delete(v);
    const s = v.$surface as { travelWith?(h: unknown): void } | null;
    try { s?.travelWith?.(null); } catch { /* its surfaces are gone with it */ }
  }
}

// ── onRetire — the DEPARTURE hook (D5 ruled the semantics, D8 the name) ──
//
// Fires when a member's PRESENCE ends — its record leaves the match, or its
// subtree is discarded — the exact symmetric of the membership-anchored
// onInit, and NEVER on window eviction (a dematerialized row's presence
// continues; the replicator marks evictions so discard stays silent for
// them). Children before parents, mirroring initTree's order; once per
// lifetime. Fired at the TOP of discard, so handlers see live state.
/** Said once per view: a press it took was carried to it after the layout moved
 *  it from under a pointer that stayed put (input.ts click rule). The press
 *  counts; the jump is what the person saw, and usually a layout that reflows
 *  when focus leaves a field. */
const CARRIED = new WeakSet<View>();
function noteCarriedPress(v: View): void {
  if (CARRIED.has(v)) return;
  CARRIED.add(v);
  console.warn(`[Declare] ${declareName(v)} moved while pressed (the layout changed during the press, often a field losing focus); the press was carried to it — keep a pressed control in place`);
}
const EVICTING = new WeakSet<View>();
const RETIRED = new WeakSet<View>();
export function markEvicting(v: View): void {
  EVICTING.add(v);
}
/** A retired subtree RECYCLED onto a new member (replicate.ts departure
 *  recycling) can retire again when that membership ends. */
export function clearRetiredTree(v: View): void {
  RETIRED.delete(v);
  for (const c of v.children) if (c instanceof View) clearRetiredTree(c);
}
/** The values an App constructed during one build starts with (build's
 *  `provides`): set around that instantiate by withHostProvides. */
let SEED_PROVIDES: Record<string, unknown> | null = null;

/** Run `fn` (a build) with `values` as the host values its root App starts
 *  with. What makes a hosted program's first evaluation see what its host
 *  provides — a DataSource url or anything else evaluated at instantiate
 *  runs before any link could deliver them. */
export function withHostProvides<T>(values: Readonly<Record<string, unknown>> | undefined, fn: () => T): T {
  if (values === undefined) return fn();
  const prev = SEED_PROVIDES;
  SEED_PROVIDES = { ...values };
  try { return fn(); } finally { SEED_PROVIDES = prev; }
}

export function fireRetireTree(v: View): void {
  if (RETIRED.has(v)) return;
  RETIRED.add(v);
  for (const c of v.children) {
    if (c instanceof View) fireRetireTree(c);
  }
  fireEvent(v, "retire");
}

/** The last local point each view could report — kept for the moment a 3D view
 *  turns edge-on (or away), where no local point exists. */
const LAST_LOCAL = new WeakMap<object, [number, number]>();

/** A pointer event's payload, in both frames (View.inputSink). */
function pointerPayload(view: View, type: string, x: number, y: number, extra: Record<string, unknown> | undefined): Record<string, unknown> {
  let rootX = x, rootY = y, lx: number, ly: number;
  if (type === "wheel") {
    lx = x; ly = y;
    rootX = typeof extra?.rootX === "number" ? extra.rootX : x;
    rootY = typeof extra?.rootY === "number" ? extra.rootY : y;
  } else {
    [lx, ly] = rootToLocal(view as unknown as InteractionView, x, y);
    if (!Number.isFinite(lx) || !Number.isFinite(ly) || Math.abs(lx) >= 1e9 || Math.abs(ly) >= 1e9) {
      [lx, ly] = LAST_LOCAL.get(view) ?? [0, 0];
    } else LAST_LOCAL.set(view, [lx, ly]);
  }
  return { deltaX: 0, deltaY: 0, ...modifiersNow(), ...extra, x: lx, y: ly, rootX, rootY };
}

/** Fire the membership-anchored `init` down an EXISTING subtree — the
 *  RECYCLED-instance arrival (replicate.ts): a live row re-pointed at a
 *  record whose presence episode is new fires that MEMBER's init without a
 *  reconstruction, the exact mirror of suppressInit on a rebuilt member
 *  whose episode continues. Parent-first, like construction's own order. */
export function fireInitTree(v: View): void {
  fireEvent(v, "init");
  for (const c of v.children) {
    if (c instanceof View) fireInitTree(c);
  }
}

// ── Auto-extent (the weather rung, ruled at the R7 checkpoint) ──────────
//
// A view whose width/height the author never set sizes to its children's
// extents — LZX's measureSize semantics (LaszloView.lzs, read for intent),
// rewritten as a *yielding derive* on the reactive core, exactly the Text
// auto-size shape: installed at attach for never-set, unowned slots on views
// that have View children, reading each child's position + size + visibility
// under tracking — so a child moving, growing, or hiding re-derives the
// parent — and displaced by a direct author write (derives yield).
//
// Two exclusions, both semantic:
//   - INVISIBLE children occupy no space (LZX's rule, and R7's layout rule —
//     one meaning of `visible=false` everywhere);
//   - a child slot that is PERCENT-BOUND on the derived axis is excluded on
//     that axis (the ruled CSS-style cycle guard: a percent resolves against
//     THIS view, so counting it would read the derive's own output).
//
// The view's own content folds in through contentExtent (an Image's natural
// bitmap size — LZX's max(resource, subviews), kept). `children` is not a
// reactive collection (R8's deliberate line), so the derives are held here
// and re-run by childrenMutated — the same explicit lifecycle layouts use.
const EXTENT = new WeakMap<View, Partial<Record<"width" | "height", Constraint>>>();

/** The handler names the pointer family answers to, made once (inputSink asks every view). */
const POINTER_HANDLERS: readonly string[] = POINTER_TYPES.map(handlerName);

const AXIS_OF = { width: "x", height: "y" } as const;

/** What a quiet drawing's rule answers: nothing to record, nothing to push. */
const QUIET_DRAWING = Symbol("quiet drawing");


// ── Deferred surfaces: the one way a waiting view comes in ────────────────
//
// A view not shown waits on a stand-in (deferred-surface.ts). It comes in —
// takes its real surface — only through `View.$ensureReal`, which every caller
// uses: a first show, the close of the settle a view attached in, and the few
// readers that need a surface while it is hidden (a view that needs its own
// surface attaching below, a mask's stencil, `travelWith`). Each step reads
// the tree as it is at that moment and holds no surface across a call, so a
// request made while another is in progress finds its work done or does its
// own part; none can make a second surface.

/** Why a waiting view came in — counted for tooling and tests, so a reader
 *  that brings in what nobody sees shows up as a number. */
export type MaterializeReason = "shown" | "settled" | "needed-below" | "stencil" | "travel";
const STATS = { deferred: 0, came: { shown: 0, settled: 0, "needed-below": 0, stencil: 0, travel: 0 } as Record<MaterializeReason, number>, hiddenCame: 0, detached: 0 };
/** How many views attached on a stand-in, how many came in (by reason), and
 *  how many of those came in while still hidden — brought in by a reader
 *  that needs the surface, the cost the deferral exists to avoid — and how
 *  many held a surface detached under a waiting ancestor instead. */
export function deferralStats(): { deferred: number; came: Record<MaterializeReason, number>; hiddenCame: number; detached: number } {
  return { deferred: STATS.deferred, came: { ...STATS.came }, hiddenCame: STATS.hiddenCame, detached: STATS.detached };
}

/** A development build checks the invariant after any settle in which views
 *  waited or came in — for those views only, each against its parent, which
 *  is where a problem shows (deferralProblems walks a whole tree, for tests) —
 *  and reports each problem once, naming the view. A production build folds
 *  this out. */
let TOUCHED: Set<View> | null = null;
const REPORTED = new Set<string>();
function noteDeferral(v: View): void {
  if (typeof __DECLARE_PRODUCTION__ !== "undefined" && __DECLARE_PRODUCTION__) return;
  if (TOUCHED === null) {
    TOUCHED = new Set();
    const check = (): void => {
      // views still to be decided at this close are not problems yet
      if (UNDECIDED.length > 0) { afterSettle(check); return; }
      const views = TOUCHED!;
      TOUCHED = null;
      for (const u of views) {
        const why = deferralProblemAt(u);
        if (why === null) continue;
        const line = `${pathOfView(u)}: ${why}`;
        if (REPORTED.has(line)) continue;
        REPORTED.add(line);
        console.error(`[Declare] deferred DOM: ${line}`);
      }
    };
    afterSettle(check);
  }
  TOUCHED.add(v);
}

/** One view against the deferral invariant: null when it holds. */
function deferralProblemAt(v: View): string | null {
  const p = v.parent;
  if (!(p instanceof View) || v.$surface === null || p.$surface === null || isDeferred(p.$surface)) return null;
  for (let u: Node | null = v; u !== null; u = u.parent) if (u instanceof View && !u.visible) return null;   // not shown: nothing to check
  if (isDeferred(v.$surface)) return "shown, still waiting for its surface";
  if (v.ignoreScroll || (v.$surface as unknown as { isTraveling?(): boolean }).isTraveling?.() === true) return null;
  const mine = (v.$surface as unknown as { element?: Element }).element, theirs = (p.$surface as unknown as { element?: Element }).element;
  return mine !== undefined && theirs !== undefined && !theirs.contains(mine) ? "its element is outside its parent's" : null;
}

function pathOfView(v: View): string {
  const parts: string[] = [];
  for (let u: Node | null = v; u !== null; u = u.parent) {
    const q = u.parent;
    parts.push(q === null ? declareName(u) : `${declareName(u)}[${q.children.indexOf(u)}]`);
  }
  return parts.reverse().join("/");
}
if (typeof __DECLARE_PRODUCTION__ === "undefined" || !__DECLARE_PRODUCTION__) (globalThis as { __declareDeferral?: unknown }).__declareDeferral = { stats: () => deferralStats(), problems: (r: View) => deferralProblems(r) };

/** Views that measure through their own element (rich text: `$measuresDetached`)
 *  hold a real surface under an ancestor still waiting — made but not inserted,
 *  measured in the renderer's offscreen room — so their ancestors need not come
 *  in for them. The ancestor's own coming in puts each one in place. Kept by
 *  view and by surface: a detached surface is never a place to insert before. */
const DETACHED = new WeakSet<View>();
const DETACHED_SURFACES = new WeakSet<Surface>();
const isPlaced = (s: Surface | null | undefined): s is Surface => s != null && !isDeferred(s) && !DETACHED_SURFACES.has(s);

/** Waiting views held back by a real ancestor that is hidden (shown once,
 *  hidden since), filed under that ancestor: its next show brings them in. */
const WAITING_UNDER = new WeakMap<View, Set<View>>();
/** The ancestor each waiting view is filed under — so a view torn down while it
 *  waits leaves the set (2026-11-01: rows discarded inside a hidden pane stayed
 *  filed, alive, under the pane until it was shown again). */
const FILED_UNDER = new WeakMap<View, View>();
/** How many views are filed there — while none are, a show looks nothing up. */
let waitingUnderCount = 0;

/** A view shown while deferral has work for it: it waits on a stand-in (it
 *  comes in), or views were filed under it while it was hidden (they do). */
function showDeferring(v: View): void {
  if (isDeferred(v.$surface)) v.$ensureReal("shown");
  else v.$surface?.setVisible(true);
  // views waiting under this one while it was hidden: shown now, they come in
  // (each re-files under a deeper hidden ancestor if one still hides it)
  const held = waitingUnderCount > 0 ? WAITING_UNDER.get(v) : undefined;
  if (held !== undefined) { WAITING_UNDER.delete(v); waitingUnderCount -= held.size; for (const w of held) { FILED_UNDER.delete(w); w.$ensureReal("shown"); } }
}

/** Views attached inside a settle (View.$attach): the settle's close brings
 *  in each one shown by then. */
let UNDECIDED: View[] = [];
function decideAtClose(v: View): void {
  if (UNDECIDED.length === 0) afterSettle(() => {
    const list = UNDECIDED;
    UNDECIDED = [];
    for (const u of list) u.$ensureReal("settled");
  });
  UNDECIDED.push(v);
}

/** The deferral invariant, over a tree: no view the user can see waits on a
 *  stand-in, and every shown view's element sits inside its parent's (a
 *  surface the view no longer holds would sit elsewhere). Returns one line
 *  per problem. Tests call it; a dev build reports it at a settle's close. */
export function deferralProblems(root: View): string[] {
  const out: string[] = [];
  const walk = (v: View): void => {
    const why = deferralProblemAt(v);
    if (why !== null) out.push(`${pathOfView(v)}: ${why}`);
    if (v.$surface !== null && isDeferred(v.$surface)) return;
    for (const c of v.children) if (c instanceof View) walk(c);
  };
  walk(root);
  return out;
}

/** The surface the next shown sibling after `v` has — where `v`'s own goes
 *  in before (a sibling still waiting for its first show has none). */
function realSurfaceAfter(v: View): Surface | null {
  const p = v.parent;
  if (p === null) return null;
  const sibs = p.children;
  for (let i = sibs.indexOf(v) + 1; i < sibs.length; i++) {
    const sib = sibs[i] as View;
    // a sibling that paints in another view's place (an overlay shown once,
    // `paintsIn` its layer) has its element there, not here: it marks no place
    // among these children, and inserting before it would land at the end
    if (sib.paintsIn != null) continue;
    const s = sib.$surface;
    if (isPlaced(s)) return s;
  }
  return null;
}

/** A view's CONTENT CELL: what reading its content size subscribes to, besides
 *  its children, and what its layout signals when the length it reports
 *  changes (layout.ts). Made on first read; a view never read this way has none. */
const CONTENT = new WeakMap<View, Cell>();
export function contentCellOf(v: View): Cell {
  let c = CONTENT.get(v);
  if (c === undefined) CONTENT.set(v, (c = new Cell()));
  return c;
}
/** The length a view's layout reports changed: its content size's readers run. */
export function contentChanged(v: View): void { CONTENT.get(v)?.changed(); }

export class View extends Node {
  /** The navigation target the compiler's link extraction (links.ts) found for
   *  this instance's activation handler — stamped by instantiate from the source
   *  element's `link`. Read only by the static extractor (static-html.ts) to wrap the
   *  subtree in `<a href>`; undefined for all but the handful of navigable views. */
  $navLink?: LinkTarget;
  declare x: number;
  declare y: number;
  declare width: number;
  declare height: number;
  /** THE CONTENT BOX — the inset between this view's own box and the room its
   *  children live in. One number insets all four sides; four are
   *  [top, right, bottom, left], clockwise from the top (the Inset house
   *  shape, value.ts). 0 by default, and a view that never names it is
   *  byte-identical to one that could not.
   *
   *  A VIEW WITH PADDING HAS AN INSIDE, and `x = 0` / `y = 0` mean that
   *  inside's origin — for EVERY child: one a layout laid, one that placed
   *  itself, one with `ignoreLayout = true`. There is no CSS-style split where
   *  an absolutely-positioned child ignores the inset (RULED 2026-09-19); the
   *  content origin is a property of the parent, and a child's position is
   *  measured in it. `100%` (and every percent) resolves against the content
   *  box too; `{ parent.width }` is the deliberate escape hatch that still
   *  means the parent's literal box, and an edge-to-edge child pairs it with a
   *  negative `x`.
   *
   *  PAINT DOES NOT MOVE. `fill`, `stroke` (per side included), `cornerRadius`
   *  and `draw()` are all this view's OWN box — a card's background still
   *  covers its padding — and the inset lives in this view's own coordinate
   *  space, so it scales and rotates with the box like any other geometry.
   *
   *  It is NOT the layout's: a layout arranges within the room it is given
   *  (`Layout.contentExtent`), and a padded view with no layout at all still
   *  has an inside. */
  /** @internal kernel-facing (the native visibility rule): a numeric mirror of scrolls, and the rule's outputs. */
  declare $scrollsOn: boolean;
  declare $visOn: boolean; declare $visScale: number; declare $visX: number; declare $visY: number; declare $visW: number; declare $visH: number;
  declare $visMode: number;
  /** The names this app EXPOSES to whatever hosts it — its own attributes,
   *  read by a host island's `exposed(…)` or a page's `app.exposed(…)`. */
  declare exposes: readonly string[];
  declare padding: Inset;
  /** @internal The inset TOTALS, one per axis (left+right, top+bottom) — the
   *  content box as two numeric slots, so a kernel expression can read it the
   *  way it reads any other slot (`parent.$insetX`). Maintained by `padding`'s
   *  push below; authored nowhere. */
  declare $insetX: number;
  declare $insetY: number;
  /** What paints this view's box: a solid Color (null = paint nothing) or a
   *  Gradient — the ruled `fill` slot, subsuming the retired backgroundColor. */
  declare fill: Fill;
  /** The painted box's corner radius (0 = square). Shapes the PAINT only —
   *  clipping stays the explicit `clip` attribute (the recorded lean). */
  declare cornerRadius: Radius;
  /** A border drawn INSIDE the box (never layout); null = none. One Stroke
   *  borders all four sides; four — [top, right, bottom, left], clockwise from
   *  the top, `null` for a bare side — border them one at a time. */
  declare stroke: BoxStroke;
  /** The box's drop shadow (cast by the border box, CSS semantics — never
   *  painted under the box itself); null = none. */
  declare shadow: Shadow | null;
  declare visible: boolean;
  declare opacity: number;
  /** Opt out of the parent's LAYOUT (this child owns its own position; the
   *  arrangement skips it) — the decoration/overlay case. */
  declare ignoreLayout: boolean;
  /** Take a share of the room the parent's layout leaves along its flow
   *  axis: the layout sizes this child along the flow (height in a column,
   *  width in a row); across the flow it is aligned like any other child.
   *  `true` is a weight of 1; a number weights the share (2 takes twice what
   *  1 does); `false` or 0 does not flex. A `Spacer` is an empty view that
   *  flexes. */
  declare flexes: boolean | number;
  /** Keep the size the content gives along the parent's flow, and give some
   *  of it up when the run is too long for the room — down to `minWidth`
   *  (`minHeight` in a column), in proportion to the size. */
  declare shrinks: boolean;
  /** The range a size the layout gives this child stays in — a flexing
   *  share, a stretch, a shrink. 0 = no limit. */
  declare minWidth: number;
  declare maxWidth: number;
  declare minHeight: number;
  declare maxHeight: number;
  /** Opt out of the parent's CLIP (outside the parent's frame this child
   *  still paints and still hits) and of its auto-extent — frame chrome that
   *  straddles the frame. Parent-scoped: ancestors' clips still apply. */
  declare ignoreClip: boolean;
  /** Opt out of the nearest enclosing SCROLL regime: this child rides the
   *  scroll frame (the window at the page altitude, the pane's frame inside a
   *  `scrolls` view) and contributes nothing to the scroll range. The fixed
   *  header, the pinned toolbar, the overlay layer. */
  declare ignoreScroll: boolean;
  declare direction: "inherit" | "ltr" | "rtl" | "auto";
  /** The pointer cursor while over this view (a CSS cursor keyword —
   *  "ew-resize", "col-resize", "pointer", …; "" = inherit). Meaningful on
   *  views that take input: the sink is the hit target on both backends. */
  declare cursor: string;
  /** "none" makes this view and its subtree transparent to the pointer, so
   *  presses fall through to whatever is behind (an overlay's rule). "" /
   *  "auto" = the normal behaviour. */
  declare pointerEvents: string;
  /** Uniform paint-only scale about (pivotX, pivotY), the view's own
   *  coordinates (default the top-left corner); 1 = no transform. Spring it for
   *  zoom effects — it never affects layout, exactly like opacity. */
  declare scale: number;
  /** The range `scale` stays in — `minWidth`/`maxWidth` for a scale: a scale written or
   *  computed outside it is held at the nearer bound. How the scale changes (a pinch,
   *  buttons) is the program's; this says only how far it may go, and tells the
   *  checking tools how large what is inside can become. null = no bound. */
  declare minScale: number | null;
  declare maxScale: number | null;
  declare pivotX: number;
  declare pivotY: number;
  /** Where this view's center is, in its own coordinates — the point that
   *  `x = center` and a layout's `align = center` put on the middle of the
   *  room. Unset, the middle of the box (`width / 2`, `height / 2`); a view
   *  whose visual middle is elsewhere says where (TextLabel: the middle of its
   *  capitals). Read it like any fact: `y = { parent.height / 2 - centerY }`. */
  declare centerX: number;
  declare centerY: number;
  /** Rotation in DEGREES, clockwise, about (pivotX, pivotY) — paint-only,
   *  like `scale`, whose pivot it shares (scale-then-rotate, one documented
   *  order). Layout never rotates; hit-testing follows the visible result
   *  through the inverse transform. */
  declare rotation: number;
  /** Per-axis scale (multiplied with the uniform `scale`) and skew in
   *  degrees — the affine completion of the transform (graphics-pass.md §5).
   *  `scaleY = 0.2` squashes a card to a sliver without changing its width;
   *  `skewX = 12` shears it. Same pivot, same one-geometry rule. */
  declare scaleX: number;
  declare scaleY: number;
  declare skewX: number;
  declare skewY: number;
  /** The third dimension (graphics-pass.md §6): rotations about X and Y in
   *  degrees and a push along Z, about the pivot, projected through the
   *  PARENT's `perspective` (0 = orthographic). `backface = hidden` hides a
   *  view showing its back. Paint and the hit walk agree (projective.ts). */
  declare rotateX: number;
  declare rotateY: number;
  declare translateZ: number;
  declare perspective: number;
  declare backface: "visible" | "hidden";
  /** Does this view leave its plane? */
  $is3D(): boolean { return this.rotateX !== 0 || this.rotateY !== 0 || this.translateZ !== 0; }

  /** This view's paint transform as one matrix, local → parent (before the
   *  view's own x/y): what every reader composes and inverts. */
  $localTransform(): Affine {
    return fromParts({ scale: this.scale, scaleX: this.scaleX, scaleY: this.scaleY, rotation: this.rotation,
      skewX: this.skewX, skewY: this.skewY, pivotX: this.pivotX, pivotY: this.pivotY });
  }
  /** The compositing operator this view LANDS with against what has already
   *  painted beneath it within the nearest isolating ancestor (compositing.md
   *  §4.1 — the App root, a group-opacity subtree, a scroller's content
   *  group, an island boundary; plain containers are transparent to
   *  blending). `normal` = plain painting. A blending view blends as a unit,
   *  children included; paint only — hit testing and focus never change. */
  declare blendMode: "normal" | "multiply" | "screen" | "overlay" | "darken"
    | "lighten" | "colorDodge" | "colorBurn" | "hardLight" | "softLight"
    | "difference" | "exclusion" | "hue" | "saturation" | "color"
    | "luminosity" | "plusLighter";
  /** How what is painted inside this view — its images and drawings, and its
   *  descendants' — looks when shown larger or smaller. `smooth` blends
   *  neighbouring pixels; `pixelated` shows every pixel as a solid block, a
   *  drawing's pixels being one to each unit of the view, so pixel art stays
   *  sharp under any scale above it. The whole subtree follows, as it follows
   *  a transform; paint only — hit testing and focus never change. */
  declare imageRendering: "smooth" | "pixelated";
  /** The frost (`frost(radius, saturation?)`; null = none): what has already
   *  painted beneath this view, sampled through a blur within the view's own
   *  painted shape — the view's `fill` then paints OVER the frosted sample,
   *  the platform-material shape. Paint only, never input. */
  declare backdrop: Backdrop | null;
  /** The view's own painted subtree, filtered as a group (graphics-pass.md
   *  §1): one filter or a list — `blur(3)`, `[blur(2), brightness(0.8)]`,
   *  `shadow(…)` for a shadow of the group's alpha, `tint(c)` for the group's
   *  alpha in one colour. Lengths in view units. Paint only, never input. */
  declare visualFilter: FilterValue;
  /** A soft alpha mask (graphics-pass.md §2): a gradient's alpha over the
   *  box, or a stencil view (`mask = { stencil }`) whose painted alpha,
   *  placed by its own x/y inside this box, masks the subtree. Applied after
   *  clip, before opacity. Paint only, never input. */
  declare mask: Mask | null;
  /** Where the view paints when not in its parent (planes.md §3.1): its surface
   *  is hosted in this view's, its x/y are in this view's frame, and it is hit
   *  there. null = its parent. */
  declare paintsIn: View | null;
  /** What a press, and a scroll, aimed past this view do while it is shown —
   *  an overlay's input policy (planes.md §8.1, outside.ts). */
  declare outsidePress: string;
  declare scrollBelow: string;
  /** Views masked BY this one (it is their stencil) — re-pushed when this
   *  view attaches, since a stencil declared after (or inside) the masked
   *  view has no surface at the masked view's own push. */
  private $maskUsers: Set<View> | null = null;

  /** Push the mask to the seam; a stencil rides as the live view itself. */
  $applyMask(m: Mask | null): void {
    const s = this.$surface;
    if (s === null) return; // pre-attach: flush replays it
    if (m === null) { s.setMask?.(null); return; }
    if (isMaskGradient(m)) { s.setMask?.({ kind: "gradient", gradient: m }); return; }
    const stencil = m as unknown as View;
    (stencil.$maskUsers ??= new Set()).add(this);
    // a stencil is read by the renderer even while hidden: it takes its surface
    // now, and its drawing, quiet while it was only hidden, records
    stencil.$ensureReal("stencil");
    stencil.$invalidateDraw();
    s.setMask?.({ kind: "view", stencil: stencil as unknown as import("./backend.js").MaskStencil });
  }
  /** Which axes of interior overflow this view scrolls — `"none"` (the View
   *  default), `"y"`, `"x"`, or `"both"`. Overflow along a declared axis
   *  becomes scroll range; along any other axis it is out of frame. */
  declare scrolls: "none" | "y" | "x" | "both";

  /** The axis a declared drag claims (`claim = x | y | both`; D8 RULED —
   *  claim-surface.md's axis-scoped drag claim). Read into InputWants at
   *  attach; `both` is the whole-gesture claim drags always had. */
  declare claim: "both" | "x" | "y";
  /** The tooltip text (planes.md tier 1 — one attribute at the use site). A
   *  non-empty tip wires this view's hover into the Tooltips service; the
   *  auto-included Tooltip singleton renders it. "" = no tip. */
  declare tooltipLabel: string;
  declare defaultPlacement: string;
  declare scrollY: number;
  declare scrollX: number;
  /** @internal The offset the PLATFORM last reported — never the eager write a
   *  `scrollTo` makes to scrollY. Where a restored place is confirmed
   *  (scroll-places.ts). Unset until the platform has reported. */
  declare $shownY?: number;
  declare $shownX?: number;
  declare scrollStartY: number;
  declare scrollStartX: number;
  declare userScrolling: boolean;
  declare scrollAnchor: string;
  /** A scrolling view that draws no scrollbars, on either axis (default false); it scrolls
   *  the same. */
  declare hideScrollbars: boolean;
  /** Keyboard focus (planes.md §13). `focusable` = a tab stop (`true`), or `quiet`:
   *  held only where the program puts focus, never a stop; `focusScope` = what
   *  Tab does at this view's edge (`none` | `stop` | `capture` | `region` | `modal`).
   *  Traversal order is the tree, overridable per view by a `tabOrder()` method.
   *  `restoresFocusTo` = where focus goes when the view that had it, inside this
   *  one, goes away (focus-place.md). */
  declare focusable: boolean | "quiet";
  declare restoresFocusTo: View | null;
  declare focusScope: string;
  /** Accessibility (accessibility.md §3): the role, a contract checked by name
   *  and type (a11y-roles.ts), and the facts roles read — every one unset (null,
   *  or "") until a class binds it, and stored nowhere until then. */
  declare accessibilityRole: string;
  declare accessibilityLabel: string;
  declare accessibilityHint: string;
  declare accessibilityHidden: boolean | null;   // null: unset (not read as hidden)
  declare accessibilityError: string;
  declare accessibilityRequired: boolean;
  declare accessibilityLive: string;
  declare accessibilityValue: number | null;
  declare accessibilityMin: number | null;
  declare accessibilityMax: number | null;
  declare accessibilityStep: number | null;
  declare accessibilityValueText: string;
  declare accessibilityChecked: boolean | null;
  declare accessibilityPressed: boolean | null;
  declare accessibilitySelected: boolean | null;
  /** The item inside this composite the keyboard is on, while focus stays on the
   *  composite (a menu's highlighted row, a list's active row, a field's suggestion). */
  declare accessibilityActiveItem: View | null;
  /** Which way the column this header heads is sorted: "none", "ascending" or "descending". */
  declare accessibilitySort: "none" | "ascending" | "descending";
  /** Where the person is, among views of its kind: "page", "step", "location", "date", "time", "item", or "none". */
  declare accessibilityCurrent: "none" | "page" | "step" | "location" | "date" | "time" | "item";
  /** Whether more than one of this list's, grid's or tree's items can be selected at once. */
  declare accessibilityMultiselectable: boolean;
  declare accessibilityLevel: number | null;
  declare accessibilityExpanded: boolean | null;
  declare accessibilityPosInSet: number | null;
  declare accessibilitySetSize: number | null;
  declare anchor: string;
  /** The linking triple (location.md §0): `link` — this view IS a link to the
   *  reference ("" = not a link); `replace` — following it overwrites the
   *  current history entry; `shows` — this view manifests the named location
   *  (its visibility is lowered to a `visible` binding at instantiation). */
  declare link: string;
  declare replace: boolean;
  declare shows: string;
  /** Clip the subtree (paint AND hit-test). Two forms on one slot: a Shape
   *  string clips to that SVG path (view-local coordinates); the boolean
   *  box-clip `true` clips to the view's own box (0,0,width,height), tracking
   *  width/height reactively so it follows an animating height every frame
   *  (tabslider-gaps.md gap 1); false/null = no clip. */
  declare clip: string | boolean | null;

  // The text face, rich-text structure, iconSize, and theme are provided values,
  // not View slots (docs/system-design/style.md): a container draws no glyphs.
  // They live with the text leaves (Text, RichText, TextInput — face + rich),
  // Icon (iconSize), and Control (theme) as provided reads. A container that
  // sets one PROVIDES it to its subtree.
  /** How this view arranges its children (language §5: a reactive slot, not
   *  a child and not a container type); null = none — absolute x/y. Written
   *  as the member `layout: SimpleLayout [ … ]`; assigning swaps the live
   *  arrangement (the pusher below), so the doc's "swap it" is a plain
   *  write. Purely model-side: the strategy's constraints move children, and
   *  those pushes cross the seam — the slot itself never does. */
  declare layout: LayoutStrategy | null;

  /** The optional draw method (the ruled rendering model): a `draw(d) { … }`
   *  member (its R5 language surface), a runtime assignment, or a subclass
   *  override — and this view draws. It runs on invalidation only, recording
   *  into a display list the backend retains; user code never enters the
   *  frame loop. Since R4 the recording runs under dependency tracking, so a
   *  body that reads a reactive attribute re-records when that attribute
   *  changes (rendering model rule 4). A view without one carries zero
   *  drawing machinery. `declare`d so the slot has no runtime presence until
   *  something provides a draw — which is also what lets the language's
   *  `draw(d) { … }` member install here through the ordinary method path
   *  (instantiate's built-in-member guard sees an absent slot). */
  declare draw?: (d: DrawContext) => void;

  /** The enclosing class instance — the node this view was *written* inside
   *  (a named class's root, or the App root, whose whole tree is the
   *  anonymous App class, language §5/§11): a class-body child points at its
   *  class instance; a class instance itself (and any use-site child) points
   *  at the OUTER scope, since its element is written in the outer body.
   *  Structure, like `parent` — set once by instantiate, not reactive. Null
   *  on the root and on hand-built trees. */
  classroot: View | null = null;

  /** This view's handle on the render backend — null until attached. */
  $surface: Surface | null = null;

  /** The backend this view attached on — what lets a view that arrives
   *  AFTER attach (a replicated instance, R8) realize itself into the live
   *  tree. Null until attached. */
  $backend: RenderBackend | null = null;

  /** The draw method's standing recording (null until one exists). Phase 1:
   *  it re-records only after value constraints settle, so a draw body
   *  always sees consistent attributes. @internal read by the visibility
   *  feed, which lands a drawing's resolution (visibility.ts). */
  $drawing: Constraint | null = null;

  /** Realize this view and its subtree on a backend: create the surface,
   *  flush the current visual state across the seam, parent it (before
   *  `before` when the tree is mutating mid-list — R8; null appends), and
   *  recurse. This is the substrate-agnostic render pass — View touches only
   *  the Surface API. After this, the attribute setters push changes to the
   *  live surface one Surface call at a time. */
  $attach(backend: RenderBackend, parentSurface: Surface | null, before: Surface | null = null): void {
    const p = profileHook;
    if (p === null) return this.$attachSelf(backend, parentSurface, before);
    p.begin();
    const t0 = performance.now();
    try { this.$attachSelf(backend, parentSurface, before); }
    finally { p.spent("attach", declareName(this), performance.now() - t0); }
  }
  private $attachSelf(backend: RenderBackend, parentSurface: Surface | null, before: Surface | null): void {
    this.$backend = backend;
    // a native text element riding this view makes it a field (native-text.ts)
    if (this.$native === undefined) this.$native = nativeTextHook !== null ? nativeTextHook(this) : null;
    // Auto-extent installs at attach, like every intrinsic sizing (Text's
    // measure derives — installed before super.attach — and an Image's
    // natural size already own or fill the slots they size, so a leaf's
    // intrinsics always win over this).
    this.$bindExtent();
    // HIDDEN AT ATTACH, on a renderer that defers (deferred-surface.ts): a
    // stand-in until first shown, and everything under a stand-in waits with
    // it. A view that needs its real surface while hidden brings its waiting
    // ancestors in first — unless all it needs the surface for is to measure
    // through it (rich text): then it holds one detached (DETACHED, above).
    let detached = false;
    if (parentSurface !== null && isDeferred(parentSurface) && this.$eagerSurface()) {
      if (this.$measuresDetached()) detached = true;
      else {
        (this.parent as View).$ensureReal("needed-below");
        parentSurface = (this.parent as View).$surface;
        before = null;
      }
    }
    // INSIDE A SETTLE, whether this view is shown is not settled yet (a row's
    // own bindings — its `visible` among them — install after it attaches): it
    // waits with a stand-in, and the settle's close brings it in if it is shown
    // then, with the values the settle arrived at.
    const later = backend.defersHidden === true && parentSurface !== null && !isDeferred(parentSurface) && isSettling() && !this.$eagerSurface();
    const defer = parentSurface !== null && !detached && (isDeferred(parentSurface) || later || (backend.defersHidden === true && !this.visible && !this.$eagerSurface()));
    if (later) decideAtClose(this);
    if (defer) { STATS.deferred++; noteDeferral(this); }
    const s = (this.$surface = defer ? new DeferredSurface() : backend.createSurface());
    if (detached) { DETACHED.add(this); DETACHED_SURFACES.add(s); STATS.detached++; }
    this.$flush(s);
    if ((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__)
      && annotator !== null && (this.accessibilityRole !== "none" || this.$leafRole?.() === "textField" || this.accessibilityLabel !== "" || this.accessibilityHidden || this.link !== "" || this.scrolls !== "none"
        || typeof (this as unknown as { tabOrder?: unknown }).tabOrder === "function")) annotator(this);
    // the place among the siblings is the model's: the first later sibling with
    // a surface of its own HERE (not a stand-in, not one painting elsewhere)
    if (!defer && !detached) parentSurface?.insertChild(s, before !== null ? realSurfaceAfter(this) : null);
    // Each child joins the surface this view has NOW: the flush, or a child
    // that needs a real surface while hidden, may have brought this view in.
    for (const child of this.children) {
      if (child instanceof View) child.$attach(backend, this.$surface ?? s);
    }
    // A travel request made before attach (the ordinary case — `onInit` runs
    // at initTree, which precedes App.attach) lands HERE, now that surfaces
    // exist. Children first: a request whose host is a descendant scroller
    // needs that surface in place.
    this.$applyTravel();
  }

  /** Read data relative to this view's inherited cursor — the runtime form
   *  every `:path` in a `{ }` body resolves to. The COMPILER emits the
   *  pre-parsed segments (`:location.city` → `this.$data(["location","city"])`,
   *  compile.ts resolveBody — data-paths.md §5's emitted plans); the string
   *  form remains for hand-written calls and the direct-instantiate dev path
   *  (expr.ts's link-time rewrite). Tracked like any read: the binding wakes
   *  when exactly this region — or any datapath on the chain above — changes.
   *  An unresolved path yields null (language §9). */
  /** Write `v` to `path` relative to this view's inherited cursor — the write
   *  twin of `$data`, the runtime half of a two-way `<->` binding (language §9,
   *  the leaf-input exception). Lands through `Dataset.set` (equality-gated →
   *  the read side that fed the field re-reads the same value and stops at the
   *  gate, so committing a draft is a no-op round-trip, not a loop). A datapath
   *  that resolves to no dataset is a no-op — there is nowhere to write.
   *  Accepts pre-parsed segments like $data, for symmetry. */
  $setData(path: string | readonly string[], v: unknown): void {
    const cursor = inheritedCursor(this);
    if (cursor === null) return;
    const segs = typeof path === "string" ? splitPath(path) : path;
    cursor.data.set([...cursor.path, ...segs], v);
  }

  /** The tree-mutation entry (R8): children were inserted/removed/reordered
   *  as a unit — re-arm the installed arrangement and re-derive auto-extent,
   *  once per burst (the replicator calls this once per reconcile, not per
   *  child). A replicated block arriving under a never-sized view can also
   *  make a slot newly derivable — bindExtent picks it up.
   *
   *  Inside a settle the work runs ONCE per view, at the settle's close: the
   *  parts a row's states build arrive one at a time, and each would otherwise
   *  tear down and reinstall the arrangement and re-derive the extent. The
   *  close is still before anything paints, and whatever read the interim
   *  geometry re-runs when the arrangement lands — the result is the one the
   *  final child list gives either way. */
  private $mutationQueued = false;
  override $childrenMutated(): void {
    if (isSettling()) {
      this.layout?.$retireNative?.();
      if (this.$mutationQueued) return;
      this.$mutationQueued = true;
      afterSettle(() => { this.$mutationQueued = false; if (!this.$tornDown) this.$applyChildrenMutated(); });
      return;
    }
    this.$applyChildrenMutated();
  }
  private $applyChildrenMutated(): void {
    this.layout?.rearm();
    if (this.$backend !== null) this.$bindExtent();
    {
      for (const size of ["width", "height"] as const) {
        // The auto-extent that owns the size NOW — not only the one EXTENT
        // recorded: one a State or a layout displaced and handed back is the
        // owner again without being the recorded derive, and it must re-list
        // too (Cadence's year column kept its desktop height). An author write
        // or binding owning the size is not an auto-extent, and is skipped.
        const o = ownerOf(this, size);
        const d = o !== null && o.isAutoExtent ? o : undefined;
        if (d !== undefined) {
          if (d.isNative && !isSettling()) {
            // outside a settle (a handler's insert, a test): re-list and
            // re-derive now, as the JS derive does
            kernel().extentRewire(d.id, this.$extentWords(size));
            d.run();
          } else if (d.isNative) {
            // inside a settle (a reconcile re-links every row): re-list ONCE
            // per settle, at the close, where the run's write folds into the
            // same settle — the extent is exact before anything paints
            if (!this.$extentRelistQueued) {
              this.$extentRelistQueued = true;
              afterSettle(() => {
                this.$extentRelistQueued = false;
                for (const s of ["width", "height"] as const) {
                  const n = ownerOf(this, s);
                  if (n !== null && n.isAutoExtent && n.isNative && n.id >= 0) {
                    kernel().extentRewire(n.id, this.$extentWords(s));
                    n.run();
                  }
                }
              });
            }
          } else {
            d.run();
          }
        }
      }
    }
  }

  /** This view's own content's extent on a size axis, folded into the
   *  auto-extent max — 0 for a plain view; Image overrides with the bitmap's
   *  natural size. Runs under tracking, so an override may read reactive
   *  state (Image reads `loaded`). */
  protected $contentExtent(size: "width" | "height"): number {
    return this.$native != null ? this.$native.contentExtent(size) : 0;
  }

  /** A windowed block's whole logical extent when this view is the scroller
   *  its rows sit in directly (replicate.ts): the rows that exist are only the
   *  window, so `contentHeight` takes the block's extent as its floor — the
   *  same range every renderer's scroll already spans. A change wakes the
   *  child-list cell extentOf already watches, so no other view pays for it. */
  private $virtualHeight = 0;

  /** A DRAGGED VIEW SIZES ITS CONTAINERS FROM WHERE IT WAS PICKED UP. While
   *  the press that drags it lasts, extentOf counts this view at its box at
   *  the press, not where the hand has taken it: a container neither grows
   *  after the drag (a scroller's range would grow ahead of autoscroll, which
   *  would chase it into empty room) nor collapses (a box sized by the very
   *  card being lifted). The drop is the program's: whatever the release
   *  writes is counted from then on. */
  private $pressHome: { x: number; y: number; width: number; height: number } | null = null;
  private $dragHome: { x: number; y: number; width: number; height: number } | null = null;
  private $freezeHome(on: boolean): void {
    const p: unknown = this.parent;
    if (on) {
      if (this.$dragHome !== null) return;
      this.$dragHome = this.$pressHome ?? this.bounds();
    } else {
      if (this.$dragHome === null) return;
      this.$dragHome = null;
    }
    if (!(p instanceof View)) return;
    // The kernel's auto-extent knows nothing of a frozen place: the
    // container's derive goes back to JavaScript, as for a 3D child.
    const d = EXTENT.get(p);
    if (on && d !== undefined) for (const k of [d.width, d.height]) k?.onDecline?.();
    p.$childListChanged();
  }

  /** A view joined or left: the hit walk's reach changes with it (interaction.ts). */
  protected override $childListChanged(): void {
    super.$childListChanged();
    markGeometry();
  }

  /** This view as a developer's report names it: its path from the App and
   *  its class (`app.chart.plot (YearChart)`). */
  $drawingName(): string {
    const parts: string[] = [];
    for (let n: Node = this; n.parent !== null; n = n.parent) parts.unshift(authoredName(n) ?? String(n.parent.children.indexOf(n)));
    return `${["app", ...parts].join(".")} (${declareName(this)})`;
  }

  $setVirtualExtent(h: number | null): void {
    this.$surface?.setVirtualExtent?.(h);
    const v = h ?? 0;
    if (v === this.$virtualHeight) return;
    this.$virtualHeight = v;
    this.$childListChanged();
  }

  /** Install auto-extent derives for whichever never-set, unowned size slots
   *  qualify — only on views with View children or a native field's text (a
   *  childless view keeps its zero-cost default; Dataset children are not
   *  geometry). Protected so the
   *  App can retarget it from content to its host. */
  protected $bindExtent(): void {
    if (this.$native == null && !this.children.some((c) => c instanceof View)) return;
    let derives = EXTENT.get(this);
    for (const size of ["width", "height"] as const) {
      if (isSet(this, size) || ownerOf(this, size) !== null) continue;
      if (derives === undefined) EXTENT.set(this, (derives = {}));
      derives[size] = this.$installKernelExtent(size) ?? markExtent(bindDerived(this, size, () => this.$extentOf(size)));
    }
  }

  /** A State or a layout let go of this view's width or height. A size the
   *  author never set is the content's again: the auto-extent that driver
   *  displaced — or never let install, when it applied at boot — takes the
   *  slot, and the parent's auto-extent re-lists its children (it skips a
   *  child whose size a percent or a flex drives, and this one no longer is).
   *  True when the slot has an owner again; else the caller restores a value. */
  $sizeReleased(size: "width" | "height"): boolean {
    if (!isSet(this, size)) this.$bindExtent();
    if (this.parent instanceof View) this.parent.$childListChanged();
    return ownerOf(this, size) !== null;
  }

  private $extentRelistQueued = false;
  /** THE KERNEL'S AUTO-EXTENT (kernel.md, the layout-pass item): the same
   *  max over the children's footprints as extentOf, evaluated natively over
   *  the table — a container with many children re-derived per frame was half
   *  the calendar's settle on the interpreter. The rule's edges are the
   *  children's geometry cells plus the child-list cell; childrenMutated
   *  re-lists them. Null (the JS derive) when the view measures its own
   *  content (Image) or a child is out of the plane; a child turning 3D
   *  later DECLINES the rule and the JS derive takes over then. */
  private $installKernelExtent(size: "width" | "height"): Constraint | null {
    // PADDING IS PART OF THE EXTENT (extentOf): the rule reads this view's inset
    // total on its axis — the `$insetX`/`$insetY` slot `padding` maintains — and
    // adds it, as extentOf adds both insets.
    if (!kernelLoaded() || !viewLayoutReady()) return null;
    if (typeof __DECLARE_DEV_SWITCHES__ !== "undefined" && __DECLARE_DEV_SWITCHES__ && (globalThis as { __declareNoKernelExtent?: boolean }).__declareNoKernelExtent === true) return null;   // the A/B switch (profiling builds only)
    if (this.$contentExtent !== View.prototype.$contentExtent || this.$native != null) return null;
    for (const c of this.children) if (c instanceof View && c.$is3D()) return null;
    const target = slotCellOf(this, size);
    if (target < 0) return null;
    if (slotCellOf(this, size === "width" ? "$insetX" : "$insetY") < 0) return null;
    const K = kernel();
    const words = this.$extentWords(size);
    if (words.length > 1000) return null;   // the scratch's reach; a JS derive walks any count
    const rule = K.extentAdd(size === "width" ? 0 : 1, target, words);
    if (rule < 0) return null;
    const k = new Constraint(`${declareName(this)}.${size} (runtime derive)`, () => undefined, () => {}, 0, true);
    k.isAutoExtent = true;
    k.targetCell = target;
    k.adoptRule(rule);
    k.onDecline = () => {
      const d = EXTENT.get(this);
      if (d === undefined || d[size] !== k) return;
      // displaced already — a binding or a state set this size since: the
      // size is that owner's, and there is nothing to take over
      if (ownerOf(this, size) !== k) { delete d[size]; return; }
      k.dispose(); release(this, size, k);
      d[size] = markExtent(bindDerived(this, size, () => this.$extentOf(size)));
    };
    own(this, size, k);
    K.run(rule);
    return k;
  }
  /** The kernel auto-extent's word list: the child-list cell, this view's inset
   *  cell on the axis, then each View child's numeric block base (the rule
   *  reads its slots by base). */
  private $extentWords(size: "width" | "height"): number[] {
    const words: number[] = [this.$structureCellId(), slotCellOf(this, size === "width" ? "$insetX" : "$insetY")];
    for (const c of this.children) if (c instanceof View && !c.$paintsElsewhere()) words.push(blockOf(c));
    return words;
  }

  /** THE CONTENT SIZE: what this view holds, with nothing in it giving way.
   *  Its drawn children's extent (below), unless its layout measured the run
   *  and reported it (a run whose children shrink or flex, a flow that wraps),
   *  and then that report, its padding added. A layout that reported the view
   *  has none (its arrangement is chosen by the size it is given) answers the
   *  drawn extent, and a rule that reads it is refused there. */
  private $extentOf(size: "width" | "height"): number {
    // what the view holds can change without any child moving (its layout
    // reports a new length): a reader of the content size hears it through
    // the view's own content cell, which exists before any layout does, so a
    // rule wired once, at bind, is wired to it
    contentCellOf(this).track();
    const L = this.layout as unknown as { $contentLength?: (s: "width" | "height") => number | null | undefined; $refuseNoContentLength?: (v: View, s: "width" | "height", how: string) => void } | null;
    const reported = L?.$contentLength?.(size);
    if (typeof reported === "number") {
      noteContentRead(this, size);
      const [top, right, bottom, left] = insetSides(this.padding);
      return reported + (size === "width" ? left + right : top + bottom);
    }
    if (reported === null && (typeof __DECLARE_PRODUCTION__ === "undefined" || !__DECLARE_PRODUCTION__) && isTracking())
      L?.$refuseNoContentLength?.(this, size, "here its content " + size + " was read to size it");
    return this.$drawnExtentOf(size);
  }

  /** What this view's drawn children cover, padding included: the content
   *  size when no layout has measured it, and always the page's scroll extent,
   *  which follows what is drawn. */
  $drawnExtentOf(size: "width" | "height"): number {
    noteContentRead(this, size);
    // The child-LIST is a dependency too: a container populated by
    // replication (or createView) starts empty — without this, a constraint
    // reading contentWidth/contentHeight at that moment tracks nothing and
    // freezes (the menu-panel bug). Attr reads below cover the children that
    // exist; the structure cell covers arrival and removal.
    this.$watchChildList();
    const axis = AXIS_OF[size];
    let max = this.$contentExtent(size);
    if (size === "height" && this.$virtualHeight > max) max = this.$virtualHeight;
    for (const c of this.children) {
      if (!(c instanceof View) || !c.visible) continue;
      if (c.ignoreClip) continue; // frame chrome: derives from the bounds, never defines them
      if (c.$paintsElsewhere()) continue; // measured in another view's frame
      // A size taken from this view's is its own output: never counted. A place
      // taken from it (center, end, a percent) counts the child at its size,
      // from the start: the view is as big as what it holds, and the child is
      // then placed in that — a label centred in a pill sized by the label.
      if (percentOwned(c, size)) continue;
      const placed = percentOwned(c, axis);
      // The TRANSFORMED footprint (bounds), not the raw slots: a scaled or
      // rotated child counts the box it visibly covers — the same geometry
      // paint and the hit walk already honor (one geometry, every reader
      // agrees; the 2026-08-13 scale ruling).
      const b = c.$dragHome ?? c.bounds();
      const extent = (placed ? 0 : (axis === "x" ? b.x : b.y)) + b[size];
      if (extent > max) max = extent;
    }
    // PADDING IS PART OF THE EXTENT, both insets. Every child's box above was
    // measured from the CONTENT origin, so nothing in `max` carries either
    // half: the leading inset is the room before the first child, the trailing
    // one the room that must still exist beyond the last of them for the box
    // to read as padded. `this.contentExtent(size)` — an Image's bitmap, a
    // Text's measured run — is content too, and sits inside the same box.
    //
    // This is also the SCROLLER's rule (RULED 2026-09-19, against CSS's decade
    // of getting it wrong): a padded scroller must stop the full bottom inset
    // after its last child, not flush against it.
    //
    // A tracked read: writing `padding` re-derives every container that sizes
    // itself. 0 for a view that was never given any — the common case, and the
    // arithmetic is one addition of two literal zeroes.
    const [top, right, bottom, left] = insetSides(this.padding);
    return max + (size === "width" ? left + right : top + bottom);
  }

  /** THIS VIEW'S CONTENT ORIGIN, in its own coordinates: the leading insets of
   *  `padding`. Every child's `x`/`y` is measured from here — laid,
   *  self-placing and `ignoreLayout` alike — which is what makes the content
   *  box a property of the view rather than of whatever arranges it. */
  $contentOrigin(): { x: number; y: number } {
    const [top, , , left] = insetSides(this.padding);
    return { x: left, y: top };
  }

  /** THE ROOM INSIDE: this view's extent on `size` less both of `padding`'s
   *  insets on that axis, never below 0. It is what `100%` and every other
   *  percent resolves against (bind.ts bindPercent), what a layout divides
   *  (`Layout.contentExtent` is this, through the arranged view), and what a
   *  class spanning its parent's content reads (library Divider).
   *  `{ parent.width }` deliberately still answers the parent's literal box —
   *  "the space I am given" versus "the parent's own width". */
  contentBox(size: "width" | "height"): number {
    const raw = size === "width" ? this.width : this.height;
    const p = this.padding;
    if (p === 0) return raw;               // identity, clamp included: see below
    const [top, right, bottom, left] = insetSides(p);
    const pair = size === "width" ? left + right : top + bottom;
    // The floor guards the INSET, not the author: an inset deeper than the box
    // would otherwise hand a layout a negative room to divide. An unpadded
    // view answers with its extent EXACTLY as written — a degenerate negative
    // width stays negative, because clamping it here would make `padding = 0`
    // observably different from no padding (a `x = center` child of a
    // collapsed, invisible row was the one place in the corpus that saw it).
    return pair === 0 ? raw : Math.max(0, raw - pair);
  }

  /** @internal THE ORIGIN SHIFT, at the seam: what this view's own `x`/`y` is
   *  measured from in the coordinates its SURFACE lives in — its position
   *  host's content origin on that axis. The host is the parent, or the
   *  scroller this view travels with (travelWith re-hosts the surface, and the
   *  position slots then mean that scroller's content coordinates).
   *
   *  One number, not a point, and an early literal 0 for the unpadded case:
   *  this runs on every position push, which is every frame of every animated
   *  or laid-out view in the tree. */
  $positionLead(axis: "x" | "y"): number {
    const t = this.$travelHost;
    const host = t === null ? this.parent : t;
    if (!(host instanceof View)) return 0;
    const p = host.padding;
    if (p === 0) return 0;
    return insetLead(p, axis);
  }

  /** The bounding-box extent of this view's visible children on each axis — the
   *  same value auto-extent derives into an *unset* size slot (`extentOf`),
   *  surfaced as read-only reactive attributes (schema.ts marks them readOnly,
   *  so a set is a compile error) so a constraint can CLAMP a size:
   *  `height = { Math.min(classroot.contentHeight, 480) }`. Reading either from
   *  a size constraint is loop-free — `extentOf` excludes percent-bound children
   *  on the derived axis, the same cycle guard auto-extent relies on. Always
   *  live, and independent of this view's own width/height. */
  get contentWidth(): number { return this.$extentOf("width"); }
  get contentHeight(): number { return this.$extentOf("height"); }

  /** This view's TRANSFORMED box in the parent's coordinates — the axis-aligned
   *  bounding box of the frame under scale-then-rotate about the pivot, the
   *  same F(p) = pivot + s·R(p−pivot) that paint, the hit walk, and the root
   *  walk compose (interaction.ts `toChildLocal` is its inverse). THE
   *  FOOTPRINT: what a layout packs and what auto-extent measures, so a
   *  `scale = 0.5` child really occupies half its slot (the fractal idiom) and
   *  a rotated card reserves the box it visibly covers. Identity when
   *  scale = 1 and rotation = 0 — the box IS x/y/width/height, at no cost.
   *  Every read is reactive (x, y, width, height, scale, pivotX, pivotY,
   *  rotation — the effects row in the compiler names exactly these), so a
   *  constraint or a place() reading it re-derives as any of them move. */
  bounds(): { x: number; y: number; width: number; height: number } {
    const f = this.footprint();
    return { x: this.x + f.x, y: this.y + f.y, width: f.width, height: f.height };
  }

  /** The POSITION-FREE half of `bounds()`: the transformed box relative to
   *  this view's own untransformed origin — `x`/`y` here are the lead offsets
   *  the transform introduces (0 when untransformed; negative when a
   *  centered-pivot scale-up grows past the origin), `width`/`height` the
   *  footprint extents. Reads ONLY width, height, scale, pivotX, pivotY,
   *  rotation — never `x`/`y` — which is what a layout's place() must consume:
   *  a strategy that read a slot it writes would wake itself and break the
   *  one-pass discipline (pinned by the re-layout test). `bounds()` is this
   *  plus the position, for every reader that is not writing the position. */
  footprint(): { x: number; y: number; width: number; height: number } {
    const w = this.width;
    const h = this.height;
    // a view out of its plane: the projected quad's bounds, position-free (projective.ts)
    if (this.$is3D()) return footprint3D(this, this.$localTransform(), this.parent instanceof View ? this.parent.perspective : 0);
    const m = this.$localTransform();
    if (isIdentityAffine(m)) return { x: 0, y: 0, width: w, height: h };
    return boxThrough(m, 0, 0, w, h);
  }

  /** This view's View children — the reactive read of the child list, and the
   *  only one there is: `children` is a plain array (machinery included, and
   *  unlike the DOM's `children` it is NOT pre-filtered), so reading it in a
   *  `{ }` tracks nothing and freezes. This wakes on arrival and removal, which
   *  is what a container populated by replication or `createView` needs.
   *
   *  Set membership only — the cell does not carry a child's own attributes, so
   *  `.length` is live while `.map(c => c.width)` would wire half of what it
   *  reads. Aggregation over a node collection is refused for exactly that
   *  reason (dep-extract); the number you want is usually in the data. */
  get childViews(): readonly View[] {
    // TRANSPARENT, not abstracted (RULED 2026-08-02, superseding D5's refusal).
    // On a virtualized block this answers with the instances that exist right
    // now — a subset, and it changes as you scroll. That was the reason the
    // read used to throw: a partial answer was indistinguishable from a whole
    // one. It is distinguishable now, because virtualization is explicit at
    // the source and legible at runtime through `virtualized`. So the honest
    // move is to say what is there and let the reader see the flag, rather
    // than refuse a question the program is entitled to ask.
    this.$watchChildList();
    return this.children.filter((c): c is View => c instanceof View);
  }

  /** Is this view's replicated content virtualized right now? Read-only, and
   *  TRACKED — the policy takes a `{ }`, so a block can engage and disengage
   *  while the program runs, and a constraint reading this follows it.
   *
   *  This is what makes `childViews` legible on a virtualized block: the list
   *  is the instances that exist, which is a subset, and this says so. Counts
   *  of the collection still come from the DATA, which is complete by
   *  definition — but that is now a thing you can see rather than a rule the
   *  runtime enforces by refusing to answer. */
  get virtualized(): boolean { return readVirtualized(this); }

  /** This view's index in the array its replication presents — 0 for the
   *  first record, following the record as others arrive and leave; -1 on a
   *  view no replication made. A fact: read-only, and a constraint reading it
   *  re-runs when the row's place changes. */
  get rowIndex(): number { return readRowIndex(this); }
  /** The first and last records of this view's replication any part of which is
   *  in view — the date chip over a chat, "rows 40–58 of 30,500" — as logical
   *  indices, -1 when none is; windowed or not, recycled rows or not. */
  get firstVisibleRow(): number { return visibleRows(this).first; }
  get lastVisibleRow(): number { return visibleRows(this).last; }

  /** Pointer-interaction intrinsics (interaction.ts): `hovered` is true while
   *  this view is on the live hit chain — the topmost visible view under the
   *  pointer and its ancestors, occlusion-correct, false on touch; `pressed`
   *  while it is on the chain captured at pointer-down (a mouse press releases
   *  dragged off, re-arms dragged back; a touch press holds while down).
   *  Read-only reactive intrinsics like `contentWidth` (schema readOnly — a
   *  set is a compile error); reading one from a constraint subscribes it.
   *  Pay-per-use: a program that never reads them allocates nothing.
   *
   *  A view that declares `disabled` (every Control) answers under that
   *  policy: while disabled it is neither hovered nor pressed, so a disabled
   *  control never lights up under the pointer. And a view's own `flash` — a
   *  Control's keyboard activation (Space/Enter) — reads as pressed, so the
   *  keyboard shows the same look a pointer press does. One pair of facts,
   *  styled against everywhere. */
  get hovered(): boolean { return !isDisabled(this) && readHovered(this); }

  /** True while this view holds keyboard focus — a reactive, read-only fact on
   *  every view, set by the focus service (`Focus.focus(v)` moves it). */
  get focused(): boolean { return readFocused(this); }
  /** Focus is on this view or anything inside it. */
  get containsFocus(): boolean { return readContainsFocus(this); }
  get pressed(): boolean { return (!isDisabled(this) && readPressed(this)) || (this as unknown as { flash?: unknown }).flash === true; }

  /** Is this view ON SCREEN — inside the viewport, not scrolled away, not in
   *  a hidden subtree? A COARSE fact that flips at threshold crossings, so
   *  binding it costs a re-derive only when the answer changes — the cheap
   *  way for a view to know it can't be seen, without touching geometry per
   *  frame. Gate ambient work on it: `running = { classroot.onScreen &&
   *  app.pageVisible }`. Fed by the backend's visibility machinery where the
   *  backend has page context (DOM: IntersectionObserver, viewport-rooted —
   *  an embedded app's box scrolled off a foreign page reads false too), and
   *  by the runtime's own ancestor walk elsewhere (canvas, native, headless —
   *  exact for everything the language can express). Armed lazily at the
   *  first tracked read, so a program that never binds it pays nothing.
   *  Read-only; for EXACT geometry ask `rootBounds()` / `rootTransform()`. */
  declare onScreen: boolean;

  /** What of me is visible, in MY OWN coordinates — `{x, y, width, height}`,
   *  the EMPTY rect (all zeros) when nothing shows. The cull-with-margin
   *  primitive: the fact reports the truth and the author's arithmetic adds
   *  the band (`visibleRect.width > -300` style margins are the app's
   *  judgement about its content, not the platform's). AT-REST delivery: it
   *  updates when motion settles and scrolling quiets, never per frame of a
   *  glide — a rung/tier decision wants the flight's END, and a fact chasing
   *  every frame would re-derive its readers sixty times a second (the
   *  idle-zero discipline). Mid-flight readers use rootBounds() in a handler.
   *  Under rotation the rect is the axis-aligned approximation. Read-only. */
  declare visibleRect: { x: number; y: number; width: number; height: number };

  /** The composed scale from MY units to DEVICE pixels — ancestor scales ×
   *  devicePixelRatio. THE raster-rung fact: an image pyramid picks its tier
   *  from it, a drawn view its backing density, without reimplementing the
   *  composed transform or reaching for a host global. Within Declare's own
   *  transforms (uniform scale + rotation — a similarity) this is exact and
   *  rotation does not participate; under a non-similar HOST transform (an
   *  embedding page's CSS) it is the largest axis ratio — the rasterization
   *  convention (what CA's contentsScale does). Same at-rest delivery as
   *  visibleRect. Read-only. */
  declare apparentScale: number;

  /** The default focus-traversal members of this view: its visible View
   *  children in source order (docs/system-design/input.md, Layer 2). The focus
   *  service descends into each; a view whose `tabOrder()` is not overridden
   *  uses this, so an all-default tree is pure tree preorder. An override may
   *  call it to compose ("the rest, minus X"). */
  tabDefault(): View[] {
    const out: View[] = [];
    for (const c of this.children) if (c instanceof View && c.visible) out.push(c);
    return out;
  }

  /** The base body of every view's `onKeyDown`: inside a `focusScope = stop`,
   *  an arrow moves focus to the next member (Right/Down) or the previous one
   *  (Left/Up), Home and End to the first and last. A handler takes the keys it
   *  wants and hands the rest on with `super.onKeyDown(e)`. The behaviour is
   *  the focus service's (keyDefaultHook), so a program with no focus carries
   *  none of it. */
  onKeyDown(e: unknown): void {
    keyDefaultHook?.(this, e);
  }

  /** Internal focus notification, called by the focus service when this view
   *  gains (true) or loses (false) Declare focus — SEPARATE from the user's
   *  `onFocus`/`onBlur` handlers, so a built-in class (TextInput) can drive
   *  its native element without occupying the author's event slot. No-op on a
   *  plain view. */
  $focusChanged(focused: boolean): void { this.$native?.focusChanged(focused); }
  /** The native text element this view is made of, when a NativeText node rides
   *  it (native-text.ts — the library TextInput). Found at attach; null when none. */
  declare $native: NativeHostLike | null | undefined;
  /** What this view is to assistive technology when it declares no role: a
   *  runtime leaf says (a run of text, a field, a picture, a document) — the
   *  semantic tree asks rather than importing the classes, so a build that
   *  leaves one out never carries it for the tree's sake. Absent on other
   *  views, and everywhere in a build without the layer (each leaf installs
   *  its own under the build flag). */
  declare $leafRole?: () => "text" | "textField" | "image" | "document";

  /** `centerX`/`centerY` was set: a `center` the kernel was computing from the
   *  box's middle (bind.ts bindAlign's fast path) now asks the view instead. */
  $centerMoved(axis: "x" | "y"): void {
    centerMovedHook?.(this, axis);
  }

  /** The self-completing exit (Node.discard does the unlink + ex-parent
   *  notify): this override only moves the DEPARTURE hook earlier for the
   *  still-linked caller — presence ends while the tree is WHOLE, so an
   *  `onRetire` reading `parent`, a datapath, or focus sees live state (the
   *  replicator's own order: fire, unlink, teardown). Unlink-first paths
   *  arrive with `parent` null and keep today's timing: teardown's own
   *  lifetime-guarded fire covers them. */
  override discard(): void {
    if (this.parent !== null) {
      if (!EVICTING.has(this)) fireRetireTree(this);
      // Focus must find its survivor while this subtree is still LINKED —
      // noteDiscarded walks the live tree for a neighbor (idempotent: the
      // teardown-path call below finds focus already moved and returns).
      focusDiscardHook?.(this);
    }
    super.discard();
  }

  /** Retire this subtree: dispose every standing computation (bindings,
   *  percents, derives, a laid parent's constraints on these slots, the draw
   *  recording), run registered teardowns (a replicator's), uninstall the
   *  arrangement, and destroy the surfaces — so no data or attribute change
   *  can ever wake work for a removed view. Children first; teardown ONLY —
   *  unlinking (and notifying the ex-parent) is discard's, the verb above. */
  override $teardown(): void {
    // Node.$teardown's body, interleaved with the view's own retirement — so
    // every step of the base is here too: the profiler's count, and the
    // structure cell, which a view that ever sized itself holds (#34: one
    // kernel cell kept per torn-down view, until the table filled).
    if (profileHook !== null) profileHook.discarded(this);
    this.$tornDown = true;
    // The departure hook (D5/D8): presence is ENDING — fire onRetire down
    // the subtree while everything is still alive, unless this discard is a
    // window EVICTION (the presence continues; the replicator marked it).
    // A verb-entry discard already fired this while LINKED; the per-lifetime
    // guard makes this second call a no-op.
    if (EVICTING.has(this)) EVICTING.delete(this);
    else fireRetireTree(this);
    // Move focus off this subtree before it is torn down (input.md §mutation).
    focusDiscardHook?.(this);
    // a view filed to come in under a hidden ancestor leaves the filing
    const filed = waitingUnderCount > 0 ? FILED_UNDER.get(this) : undefined;
    if (filed !== undefined) {
      FILED_UNDER.delete(this);
      const set = WAITING_UNDER.get(filed);
      if (set !== undefined && set.delete(this)) { waitingUnderCount--; if (set.size === 0) WAITING_UNDER.delete(filed); }
    }
    // EVERY child, not just Views: an Animator/Spring child is a Node, and its
    // `to`/`attribute` bindings must be disposed too (else they leak, subscribed
    // to whatever they read — e.g. a Spring `to = { app.openSection … }`).
    for (const child of this.children) child.$teardown();
    runRetire(this);
    const undoLayout = INSTALLED.get(this);
    if (undoLayout !== undefined) {
      INSTALLED.delete(this);
      undoLayout();
    }
    // The layout goes with the view it arranges (a layout arranges one view).
    // Uninstalled but never torn down, it kept its own rules bound, its cells
    // listed, and its methods' scope — the view's classroot — alive: every
    // torn-down view with a layout stayed in memory with everything it held
    // (2026-11-01, found churning a chat app's conversations).
    const lay = LAYOUT_NODE.get(this);
    if (lay !== undefined) { LAYOUT_NODE.delete(this); lay.$teardown(); }
    disposeBindings(this);
    freeCells(this);
    this.$structure?.free();
    retireVisibility(this);   // the visibility feed dies with the view
    this.$drawing?.dispose();
    this.$drawing = null;
    const s = this.$surface;
    this.$surface = null;
    this.$backend = null;
    s?.destroy();
  }

  /** Does this view need its real surface even while hidden? A view the
   *  renderer measures or that holds live state in its element says yes. */
  protected $eagerSurface(): boolean { return this.$native != null; }

  /** Is that need only to measure through the surface? Such a view (rich text)
   *  can hold it detached under a waiting ancestor instead of bringing the
   *  ancestor in. A view with live state in its element (media, an editor, an
   *  island) answers no. */
  protected $measuresDetached(): boolean { return false; }

  /** Bring this view in if it waits on a stand-in (deferred-surface.ts): the
   *  ONE way a waiting view takes its real surface. "shown" and "settled"
   *  bring it in only when it and every waiting ancestor are shown; the others
   *  are readers that need the surface while it is hidden. The waiting chain
   *  above it comes in first, top down. Returns whether it has a real surface. */
  $ensureReal(why: MaterializeReason): boolean {
    if (this.$surface === null) return false;
    // held detached: in place when the waiting parent comes in, which puts it there
    if (DETACHED.has(this)) return (this.parent as View).$ensureReal(why) && !DETACHED.has(this);
    if (!isDeferred(this.$surface)) return true;
    const chain: View[] = [];
    for (let u: View | null = this; u !== null && u.$surface !== null && isDeferred(u.$surface); u = u.parent instanceof View ? u.parent : null) chain.push(u);
    const top = chain[chain.length - 1];
    const p = top.parent instanceof View ? top.parent : null;
    if (p === null || p.$surface === null) return false;                       // not attached
    if (why === "shown" || why === "settled") {
      if (chain.some((u) => !u.visible)) return false;      // not shown yet: it comes in with what shows it
      // a real ancestor that is hidden (shown once, hidden since): wait under it
      for (let u: Node | null = p; u !== null; u = u.parent) {
        if (u instanceof View && !u.visible) {
          let set = WAITING_UNDER.get(u);
          if (set === undefined) WAITING_UNDER.set(u, (set = new Set()));
          if (!set.has(this)) { set.add(this); waitingUnderCount++; FILED_UNDER.set(this, u); }
          return false;
        }
      }
    }
    for (let i = chain.length - 1; i >= 0; i--) chain[i].$comeIn(why);
    return this.$surface !== null && !isDeferred(this.$surface);
  }

  /** Is this view, and every ancestor, shown? */
  private $shownChain(): boolean {
    for (let u: Node | null = this; u !== null; u = u.parent) if (u instanceof View && !u.visible) return false;
    return true;
  }

  /** One waiting view takes its real surface, its parent being real: the
   *  current state flushed in as at attach, in before the next sibling that
   *  has one, then its shown children, then what the stand-in kept. Each step
   *  reads the tree as it is now — nothing here is held across a call. */
  private $comeIn(why: MaterializeReason): void {
    const stand = this.$surface;
    if (stand === null || !isDeferred(stand) || this.$backend === null) return;
    const p = this.parent instanceof View ? this.parent : null;
    if (p === null || p.$surface === null || isDeferred(p.$surface)) return;
    STATS.came[why]++;
    if (!this.$shownChain()) STATS.hiddenCame++;
    noteDeferral(this);
    const s = (this.$surface = this.$backend.createSurface());
    this.$flush(s);
    // the flush pushes this view's state, and a push can run what closes a gate
    // above it: if the parent lost its surface meanwhile (torn down, or put back
    // to wait), there is nowhere to come in, and nothing to do
    if (this.$tornDown || p.$surface === null || isDeferred(p.$surface)) return;
    p.$surface.insertChild(s, realSurfaceAfter(this));
    for (const c of this.children) {
      if (!(c instanceof View)) continue;
      if (DETACHED.has(c)) c.$placeDetached();          // shown or not: it has its surface
      else if (c.visible) c.$comeIn(why);
    }
    // what reached the stand-in outside the flush (a row's place, a scroll
    // request), in its latest form
    const annotated = stand.keptSemantics;
    stand.replayInto(s);
    // the annotator learns the view's element now it has one, so focus the
    // platform gives that element (a screen reader's) reaches the view
    if (annotated && annotator !== null) annotator(this);
    this.$applyTravel();
  }

  /** A view held detached takes its place, its parent having come in. */
  private $placeDetached(): void {
    const s = this.$surface, p = this.parent instanceof View ? this.parent : null;
    if (s === null || p === null || p.$surface === null || isDeferred(p.$surface)) return;
    DETACHED.delete(this);
    DETACHED_SURFACES.delete(s);
    p.$surface.insertChild(s, realSurfaceAfter(this));
  }

  /** Push this view's full visual state across the seam. Subclasses extend
   *  it with their capabilities (Text, Image); it runs before the children
   *  attach, so a backend that keeps content in arrival order (the DOM) gets
   *  exactly the paint order the Canvas walk uses: content, then children. */
  protected $flush(s: Surface): void {
    this.$flushView(s);
    this.$native?.flushed(s);
  }
  private $flushView(s: Surface): void {
    // Pushers fire on CHANGE; the attach flush carries pre-attach state
    // across (the Image.fit discipline). Text selection is realized by
    // the text leaves themselves (Text/TextInput's `selectable` push), which
    // read the ambient `selectable` provided value. A container that PROVIDES
    // `selectable = true` is additionally a selection SURFACE, so a press in the
    // gap between its leaves anchors on it (backend.setSelectableRegion).
    if (localProvision(this, "selectable") === true) s.setSelectableRegion?.(true);
    // an armed visibility feed follows the view onto its (re)attached surface
    reattachVisibility(this);
    // The position lands in the parent's CONTENT coordinates — x/y plus the
    // parent's leading inset, the one place the origin shift reaches paint
    // (the pushers below do the same for every later change). Everything past
    // the seam then sees ordinary surface geometry: the canvas compositor's
    // walk, its hit test, the native host's ops and the browser's own
    // scrollable overflow all honour padding without knowing it exists.
    s.setX(this.x + this.$positionLead("x"));
    s.setY(this.y + this.$positionLead("y"));
    s.setWidth(this.width);
    s.setHeight(this.height);
    if (!insetIsZero(this.padding)) s.setPadding?.(this.padding);
    syncPaddedRange(this);
    s.setFill(this.fill);
    // Decoration beyond the flat fill is pay-per-use at the seam too: an
    // undecorated box exercises exactly the calls it always did (pushers
    // carry any post-attach change regardless).
    if (this.cornerRadius !== 0) s.setCornerRadius(this.cornerRadius);
    if (this.stroke !== null) s.setStroke(this.stroke);
    if (this.shadow !== null) s.setShadow(this.shadow);
    s.setVisible(this.visible);
    s.setOpacity(this.opacity);
    if (this.ignoreClip) s.setIgnoreClip?.(true);
    if (this.ignoreScroll) s.setIgnoreScroll?.(this.$pinsToFrame());
    for (const a of this.$endAnchor) s.setEndAnchor?.(a as "x" | "y", true);
    if (this.cursor !== "") s.setCursor(this.cursor);
    if (this.hideScrollbars) s.setScrollbar?.(false);
    if (this.pointerEvents !== "") s.setPointerEvents(this.pointerEvents);
    if (this.direction !== "inherit") s.setDirection?.(this.direction);
    if (this.scale !== 1 || this.pivotX !== 0 || this.pivotY !== 0 || this.rotation !== 0
        || this.scaleX !== 1 || this.scaleY !== 1 || this.skewX !== 0 || this.skewY !== 0 || this.$is3D()) pushTransform(this);
    if (this.perspective !== 0) s.setPerspective?.(this.perspective);
    if (this.blendMode !== "normal") s.setBlend?.(this.blendMode);
    if (this.imageRendering !== "smooth") s.setScaling?.(this.imageRendering);
    if (this.backdrop !== null) s.setBackdrop?.(nullIfEmpty(filterList(this.backdrop)));
    if (this.visualFilter !== null) s.setFilter?.(nullIfEmpty(filterList(this.visualFilter)));
    if (this.mask !== null) this.$applyMask(this.mask);
    // a stencil attaching late: the views it masks re-push, now with a surface
    if (this.$maskUsers !== null) for (const u of this.$maskUsers) if (u.mask === (this as unknown as Mask)) u.$applyMask(u.mask);
    this.$applyClip(this.clip);
    // The facts' read halves: the platform mirrors its offset and its
    // in-motion state in; nothing here pushes out (a request is a verb call).
    const scrolling = (a: boolean) => { this.$scrollingChanged(a); };
    if (this.scrolls === "y" || this.scrolls === "both") s.setScroll?.(true, (y) => { this.scrollY = y; this.$shownY = y; }, scrolling);
    if (this.scrolls === "x" || this.scrolls === "both") s.setScrollX?.(true, (x) => { this.scrollX = x; this.$shownX = x; }, scrolling);
    // A DECLARED START, applied once as a request (a hidden pane holds it —
    // dom-backend SCROLL_WANT; boot.ts re-applies after the first layout).
    if (this.scrollStartY !== 0) this.$surface?.scrollToY?.(this.scrollStartY);
    if (this.scrollStartX !== 0) this.$surface?.scrollToX?.(this.scrollStartX);
    // a request the program made before there was a surface comes after the start
    const held = this.$heldScroll;
    if (held !== null) {
      this.$heldScroll = null;
      if (held.y !== undefined) this.$surface?.scrollToY?.(held.y);
      if (held.x !== undefined) this.$surface?.scrollToX?.(held.x);
    }
    const sink = this.$inputSink();
    if (sink !== null) s.setInput(sink, this.$inputWants());
    // a linked view wears the link affordance from first paint (rewireInput
    // carries post-attach changes; this is the attach-time half), and realizes
    // its REAL anchor where the backend can (location.md §0.4)
    if (this.cursor === "" && this.link !== "") s.setCursor("pointer");
    if (this.link !== "") s.setLink?.(this.link, (this as unknown as { label?: string }).label ?? "");
    // (a stand-in shows nothing: the drawing records when the view is first shown)
    if (this.draw && !isDeferred(s)) { if (this.$drawing !== null) this.$drawing.run(); else this.$bindDraw(); }
  }

  /** THE HIT TEST: the view under a root-space point, or null. The same walk
   *  the pointer is routed by (interaction.ts) — clip shapes, scale, pivot,
   *  `pointerEvents`, and `ignoreClip` all count exactly as they do for a real
   *  press — so what a handler computes and what the runtime routes can never
   *  disagree. Answers the deepest (topmost) view; walk `.parent` to find an
   *  eligible ancestor:
   *
   *      onPointerUp(e) {
   *          let t = app.viewAt(e.rootX, e.rootY)
   *          while (t != null && t.accept == null) t = t.parent
   *          if (t != null) t.accept(dragged)
   *          },
   *
   *  Root-space, like every pointer event's `rootX`/`rootY`, so a drag can
   *  pass its own event's root point straight in. (Root-space is the
   *  root's CONTENT space; the walk itself runs in frame space, so the root's
   *  own scroll converts here at the boundary — the contract stays exactly
   *  what the drag pairing needs, scrolled or not.) */
  viewAt(x: number, y: number, except: View | null = null): View | null {
    const r = (this.$root ?? this) as View;
    return hitAt(r, x - r.scrollX, y - r.scrollY, false, except) as View | null;
  }

  /** Does this view's box contain the root-space point? Geometry only — what
   *  paints ON TOP is `viewAt`'s question — so a drop target can ask about
   *  itself without walking the tree. */
  containsPoint(x: number, y: number): boolean {
    return boxContains(this, x, y);
  }

  /** This view's origin in ROOT space (the root's content coordinates — the
   *  same space `viewAt` takes and drag events carry). THE one walk
   *  (interaction.ts): translate per level MINUS every intermediate scroll
   *  offset, with the root's own scroll added back at the boundary — so an
   *  overlay anchored by it (a menu at a pointer, a popover under a control)
   *  lands where the view is SEEN, at any scroll. Classes call this
   *  instead of hand-accumulating ancestor x/y, which is scroll-blind. */
  /** This view's BOX in root space — rootOrigin()'s sibling for the whole
   *  frame: the transformed axis-aligned box (ancestor scale/rotation
   *  composed, every intermediate scroll subtracted; interaction.ts
   *  rootFrameBox — the hit walk's own math). A one-shot QUERY, deliberately
   *  not a fact: absolute geometry depends on every ancestor, and a live slot
   *  would re-derive on each scrolled pixel. Compose with the viewport facts
   *  for "where am I on screen": `rootBounds().y - app.scrollY` against
   *  `app.hostHeight`. For the coarse question, bind `onScreen` instead. */
  rootBounds(): { x: number; y: number; width: number; height: number } {
    const b = rootFrameBox(this as unknown as InteractionView);
    const r = (this.$root ?? this) as View;
    return { x: b.x + r.scrollX, y: b.y + r.scrollY, width: b.width, height: b.height };
  }

  /** @internal the facts' feed (visibility.ts), armed by the attribute
   *  table's onTrack — the first tracked read of a fact — and by a drawing. */
  $armVisibility(): void {
    // a torn-down view has no feed to arm: one armed now is never retired
    if (this.$tornDown) return;
    armVisibility(this);
  }

  /** The composed transform from MY frame to ROOT-frame space — `{x, y,
   *  scale, rotation}`, the similarity the language's transforms compose to
   *  (scroll-aware, the hit walk's own math). The METHOD tier's exact answer;
   *  the facts above are its coarse, at-rest companions. */
  rootTransform(): { x: number; y: number; scale: number; rotation: number } {
    const t = rootTransform(this as unknown as InteractionView);
    const r = (this.$root ?? this) as View;
    return { x: t.tx + r.scrollX, y: t.ty + r.scrollY, scale: t.scale, rotation: t.rotation };
  }

  /** The composed similarity from MY frame to `other`'s — `{x, y, scale,
   *  rotation}` — across the islands between our programs: a program hosted
   *  in a window places its menu against the host's layer with it. */
  transformTo(other: View): { x: number; y: number; scale: number; rotation: number } {
    return transformBetween(this as unknown as InteractionView, other as unknown as InteractionView);
  }

  rootOrigin(): { x: number; y: number } {
    const o = rootFrameOrigin(this as unknown as InteractionView);
    const r = (this.$root ?? this) as View;
    return { x: o.x + r.scrollX, y: o.y + r.scrollY };
  }

  /** The axes this view is placed at the END of its parent on (`y = end`) —
   *  for a view pinned to the page, its surface anchors there (setEndAnchor). */
  $endAnchor = new Set<string>();

  /** Does `ignoreScroll` pin this view? Only against its OWN parent's scroll:
   *  a child of a scroller, or of the App (the page). One nested deeper has no
   *  scroll to opt out of — its parent does not scroll — so it scrolls with
   *  its parent, on every backend and in every hit walk alike (the boot check
   *  names it, and where it would pin). */
  $pinsToFrame(): boolean {
    const p = this.parent;
    return this.ignoreScroll && p instanceof View && (!(p.parent instanceof View) || p.scrolls !== "none");
  }

  /** The view this one paints in when that is not its parent, else null. */
  private get $travelHost(): View | null {
    const p = this.paintsIn;
    return p instanceof View && p !== this.parent ? p : null;
  }

  /** The host this view is listed under as a paint guest (planes.md §3.1). */
  $guestOf: View | null = null;

  /** `paintsIn` changed: move the guest listing, re-host the surface, and let
   *  the declared parent re-arrange and re-measure without it (or with it). */
  $paintHostChanged(): void {
    const host = this.$travelHost;
    const moved = this.$guestOf !== host;
    if (moved) {
      if (this.$guestOf !== null) {
        const g = this.$guestOf.$paintGuests;
        const i = g.indexOf(this);
        if (i >= 0) g.splice(i, 1);
      }
      if (host === null) PAINTING_ELSEWHERE.delete(this);
      if (host !== null) {
        PAINTING_ELSEWHERE.add(this);
        host.$paintGuests.push(this);    // entry order: the latest guest paints last
        // a discarded guest leaves its host's listing; paintsIn itself may be
        // a constraint, so the listing is undone rather than the attribute
        if (this.$guestOf === null) onDiscard(this, () => {
          const at = this.$guestOf;
          if (at !== null) { const i = at.$paintGuests.indexOf(this); if (i >= 0) at.$paintGuests.splice(i, 1); }
          this.$guestOf = null;
          PAINTING_ELSEWHERE.delete(this);
        });
      }
      this.$guestOf = host;
    }
    if (host !== null) { this.$ensureReal("travel"); host.$ensureReal("travel"); }
    this.$applyTravel();
    // Only a real move re-arranges the parent. The focus ring re-writes the
    // same host on every geometry event, and re-laying out its parent each
    // time made new geometry, so the next event wrote again: a settle that
    // never closed (afterSettle re-armed, Tab through the tracker's header).
    const p = this.parent;
    if (moved && p instanceof View) p.$childrenMutated();
  }

  /** Views painting in this one though declared elsewhere, in entry order. */
  $paintGuests: View[] = [];

  /** Does this view paint somewhere other than its parent? */
  $paintsElsewhere(): boolean { return this.$travelHost !== null; }

  /** Does this view never paint at all (an Audio)? A layout does not lay it:
   *  it would take a slot, and a gap, for nothing anyone sees. */
  $paintsNothing(): boolean { return false; }

  private $applyTravel(): boolean {
    const scroller = this.$travelHost;
    const s = this.$surface as (Surface & { travelWith?(h: unknown): void; isTraveling?(): boolean }) | null;
    if (s === null || typeof s.travelWith !== "function") return false;
    if (scroller === null) {
      if (s.isTraveling?.() === true) { s.travelWith(null); this.$repushPosition(); }
      return false;
    }
    if (scroller.$surface === null || isDeferred(scroller.$surface)) return false;
    s.travelWith(scroller.$surface);
    // The position host changed, so the content origin this view's x/y is
    // measured from did too (positionLead). Nothing wrote x or y, so only an
    // explicit re-push lands it.
    this.$repushPosition();
    return true;
  }

  /** @internal Re-send x/y through the seam against the CURRENT position host
   *  — the one case where the realized position changes without either slot
   *  moving (a padding write on the host, a travelWith that re-hosts the
   *  surface). */
  $repushPosition(): void {
    const s = this.$surface;
    if (s === null) return;
    s.setX(this.x + this.$positionLead("x"));
    s.setY(this.y + this.$positionLead("y"));
  }

  /** Scroll this view to the top of its nearest scrolling ancestor — the
   *  imperative companion to the reactive `scrolls`/`scrollY` pair (a click
   *  handler calls it to jump to a target). Both backends do the work in their
   *  Surface; a no-op before attach or with nothing scrolling above. (Named for
   *  the platform primitive — `reveal` is deliberately left free as a member name,
   *  e.g. a `reveal:` fade-in Spring.) */
  scrollIntoView(align?: "start" | "nearest", smooth?: boolean, inset?: number): void {
    const held = userScrolling(this);
    if (held !== null) { held.$pendingScroll = () => this.scrollIntoView(align, smooth, inset); return; }
    this.$surface?.scrollIntoView(align, smooth, inset);
  }

  /** @internal A request made while the USER is scrolling this scroller waits
   *  until that scroll is over; only the latest one is kept (the scroll verbs
   *  store themselves here, $scrollingChanged runs it). */
  $pendingScroll: (() => void) | null = null;

  /** @internal The platform reported the user's scroll starting or ending. */
  $scrollingChanged(a: boolean): void {
    this.userScrolling = a;
    noteUserScroll(this, a);
    if (a) dropWaitingScroll(this);
    if (!a && this.$pendingScroll !== null) { const f = this.$pendingScroll; this.$pendingScroll = null; f(); }
  }

  /** Ask this scroller to go to offset `y` — a REQUEST, not an assignment
   *  (platform-authorship.md): the platform clamps it to the real scroll
   *  range, and a surface that cannot take it yet (a hidden pane) HOLDS it
   *  and applies it when it can (dom-backend SCROLL_WANT/reassertScroll).
   *  `Infinity` means the far end — "scroll to the bottom" with no magic
   *  number (each backend resolves it against the range it alone knows).
   *  The `scrollY` fact follows: a finite request lands in the model now
   *  (the same write an assignment made), and the surface's mirror settles
   *  it to the clamped truth; a non-finite request leaves the fact to the
   *  mirror alone, so the model never holds `Infinity`. The surface call is
   *  deliberately unconditional — an equality-gated model write must not
   *  swallow the request (the boot-time trap applyDeclaredScroll records). */
  scrollTo(y: number | { x?: number; y?: number }, glide?: { duration?: number; easing?: string }): void {
    if (this.userScrolling) { this.$pendingScroll = () => this.scrollTo(y, glide); return; }   // the user's hand first
    // BOTH AXES AT ONCE — `scrollTo({ x, y })`: one request, so a request
    // waiting on the user's hand holds both, not only whichever came last
    if (typeof y === "object") {
      if (y.x !== undefined) this.scrollToX(y.x, glide);
      if (y.y !== undefined) this.scrollTo(y.y, glide);
      return;
    }
    noteScrollRequest(this, y);
    if (Number.isFinite(y) && glide === undefined) this.scrollY = y;   // a glide arrives through the mirror as it moves
    // asked before the view has a surface (an onInit): held, and asked of the
    // surface once it has one — the model alone never stands for the offset
    if (this.$surface === null) { (this.$heldScroll ??= {}).y = y; return; }
    this.$surface.scrollToY?.(y, glide);
  }

  /** A request made before this view had a surface, put to it once it has one. */
  private $heldScroll: { x?: number; y?: number } | null = null;

  /** Put an offset the model has taken to the surface — or, before the view
   *  has one, hold it for the surface it gets (as scrollTo holds a request):
   *  a correction made while the tree is still building (an end pane over a
   *  virtualized list knows its extent before attach) must not be lost. */
  $putScrollY(y: number): void {
    if (this.$surface === null) { (this.$heldScroll ??= {}).y = y; return; }
    this.$surface.scrollToY?.(y);
  }

  /** The horizontal twin of `scrollTo` — same request/clamp/hold contract,
   *  for a `scrolls = x` (or `both`) view. */
  scrollToX(x: number, glide?: { duration?: number; easing?: string }): void {
    if (this.userScrolling) { this.$pendingScroll = () => this.scrollToX(x, glide); return; }
    if (Number.isFinite(x) && glide === undefined) this.scrollX = x;
    if (this.$surface === null) { (this.$heldScroll ??= {}).x = x; return; }
    this.$surface.scrollToX?.(x, glide);
  }

  /** A RELATIVE request — `scrollBy(dx, dy[, glide])`: the same contract as
   *  `scrollTo`/`scrollToX`, measured from the current facts. The optional
   *  glide is the provider's own motion (see ScrollGlide in backend.ts). */
  scrollBy(dx: number, dy: number, glide?: { duration?: number; easing?: string }): void {
    if (dy !== 0) this.scrollTo(this.scrollY + dy, glide);
    if (dx !== 0) this.scrollToX(this.scrollX + dx, glide);
  }

  /** Promotion (planes.md §1 — order is a slot): re-link this view among its
   *  siblings, tree and surface both. `raise()` moves it to the FRONT (last
   *  child — stacking is source order); `raise(below)` moves it to just BENEATH
   *  a sibling instead, so a pinned band above it (e.g. the dock's minimized
   *  windows) stays on top. Same parent only — the verb form of z-order, no
   *  numbers. A Menu raises at open; a Window raises on activation.
   *
   *  A TRAVELING surface (travelWith) keeps its host: its parentage is the
   *  travel host's business, and re-seating it under the model parent would
   *  drag it home while its position slots still read the host's CONTENT
   *  coordinates — the ring painting a scroller's origin above its target.
   *  The MODEL order still moves; only the surface seat is left alone. */
  /** Imperative creation (planes.md §7): instantiate a class by NAME
   *  into THIS view — the receiver is the parent, and with it the new
   *  instance's scope and data anchor (`classroot` resolution and `datapath`
   *  inheritance boot against it). A full citizen: bindings installed, init
   *  fired, and the arrangement/auto-extent notified (childrenMutated).
   *  Resolves against the tree's program registry (via `root`); a name
   *  referenced only here needs `use [ Name ]` to survive static tracing.
   *  `props` are post-init writes (`datapath: record` gives the instance a
   *  data context — replication's convention). The pair of `discard()`. */
  createView(tag: string, props?: Record<string, unknown>): View {
    if (viewCreator === null) throw new Error(diag`createView: the instantiation module is not loaded`);
    return viewCreator(this.$root as View, tag, this, props);
  }

  raise(below?: View | null): void {
    const p = this.parent;
    if (!(p instanceof View)) return;
    const away = (this.$surface as (Surface & { isTraveling?(): boolean }) | null)?.isTraveling?.() === true;
    if (below == null || below === this || below.parent !== p) {
      // already frontmost in the model — but the surface may not be: a sibling
      // that travelled and came home (the focus ring) re-seats at the end of its
      // parent, past this one. The front is re-asserted on the surface too
      // (insertChild does nothing when it is already there).
      if (p.children[p.children.length - 1] !== this) {
        p.$removeChild(this);
        p.$insertChild(this, p.children.length);
      }
      if (!away && this.$surface !== null && p.$surface !== null && !isDeferred(this.$surface)) p.$surface.insertChild(this.$surface, null);
      return;
    }
    if (p.children[p.children.indexOf(below) - 1] === this) return;   // already just beneath `below`
    p.$removeChild(this);
    const at = p.children.indexOf(below);
    p.$insertChild(this, at < 0 ? p.children.length : at);
    if (!away && this.$surface !== null && p.$surface !== null && !isDeferred(this.$surface)) {
      p.$surface.insertChild(this.$surface, realSurfaceAfter(this));
    }
  }

  /** This view's input route, or null when it answers no pointer event —
   *  interactivity *derives* from declared handlers (Decisions §R5): a view
   *  with none is never wired (pay-per-use) and stays transparent to input,
   *  which is what lets a decorative child sit over an interactive parent
   *  without stealing its clicks (LZX's `clickable` intent, made automatic).
   *  A handler receives one plain event argument — the pointer position in
   *  this view's own coordinates. */
  /** Does a press on this view's box stop here — a handler, a tip, a link or a
   *  scroll axis declared (the rule `$inputSink` wires by)? What a checking
   *  tool asks to know where a real press would go (interaction.ts pressAt). */
  $takesPointer(): boolean {
    const self = this as unknown as Record<string, unknown>;
    for (const h of POINTER_HANDLERS) if (typeof self[h] === "function") return true;
    // a native field takes its own presses (the caret, the focus), declared or not
    const leaf = (this as unknown as { $leafRole?: () => string | null }).$leafRole?.();
    // a focusable view takes a press as a focus (focus.ts pressAt)
    return this.scrolls !== "none" || this.tooltipLabel !== "" || this.link !== "" || leaf === "textField" || this.focusable === true;
  }

  private $inputSink(): InputSink | null {
    const self = this as unknown as Record<string, unknown>;
    let handled = false;
    for (const h of POINTER_HANDLERS) if (typeof self[h] === "function") { handled = true; break; }
    // A tip-carrying view is hover-interactive by that fact alone (pay-per-use
    // extends to the tip attribute): its sink reports over/out/press to the
    // Tooltips service; declared handlers, when present, fire exactly as before.
    // A LINKED view is interactive by the same rule (location.md §0.4): `link`
    // grants interest the way a handler does, and a plain click follows the
    // reference — AFTER any declared onClick (handler first, then follow; the
    // handler cannot cancel — veto belongs to onFollowLink, or to link = "").
    // A SCROLLER is interactive by the same rule. `scrolls` declares that this
    // view answers drags and wheels over its box, and the answer is scrolling —
    // performed by the platform's scroll process rather than by a method, which
    // is what makes it look like an exception and is not one. The consequence
    // the walk needs is that a scroller TAKES the point: content behind it is
    // not reachable through it, exactly as on the web and in every native
    // toolkit, and a tap on its empty area does not fall through to whatever
    // was declared beneath it.
    const scroller = this.scrolls !== "none";
    if (!handled && !scroller && this.tooltipLabel === "" && this.link === "") return null;
    return (type, x, y, extra) => inPointer(() => {
      // A disabled view takes no click, as a disabled button on the web takes
      // none: it is not hovered or pressed either (below). A control whose
      // `onClick` IS the use site's action (Button) has no base code of its own
      // on that path to ask, so the rule is the runtime's.
      if (type === "click" && isDisabled(this)) return;
      // A click carried to the view pressed (input.ts: the pointer stayed put and
      // the layout moved this view from under it) lands only while it is shown;
      // the move is said once, since it is a jump the person saw
      if (type === "click" && (extra as { carried?: boolean } | undefined)?.carried === true) {
        for (let n: View | null = this; n !== null; n = n.parent instanceof View ? n.parent : null) {
          if (!n.visible) return;
          if (n.parent === null && (n as unknown) !== (this.$root as unknown)) return;
        }
        noteCarriedPress(this);
      }
      if (this.tooltipLabel !== "") {
        if (type === "pointerOver") Tooltips.over(this);
        else if (type === "pointerOut") Tooltips.out(this);
        else if (type === "pointerDown") Tooltips.hide();
      }
      // One plain event argument, in both frames: `x`/`y` in this view's own
      // coordinates (through its whole transform — scale, rotation, 3D) and
      // `rootX`/`rootY` in root space, the frame a drag reads because it does
      // not move with the dragged view; `deltaX`/`deltaY` the root-space
      // movement since the press (a wheel's own deltas are its scroll amount);
      // plus whatever fact this kind carries (`canceled`, the finger list).
      // Every sender hands the ROOT point, except a wheel, which each
      // renderer's own walk delivers locally with its root point beside it.
      // The drag's own behaviours ride the drag events (docs/system-design/
      // drag.md): the view's place is held from the start, and a drag near a
      // scroller's edge scrolls it and hears `onDrag` again each frame
      // (drag-autoscroll.ts).
      if (type === "dragStart") { this.$pressHome = this.bounds(); dragStarted(this); }
      else if (type === "drag") this.$freezeHome(true);
      const payload = pointerPayload(this, type, x, y, type === "drag" || type === "dragStart" || type === "dragEnd" ? dragDeltas(this, extra) : extra);
      if (handled) fireEvent(this, type, payload);
      if (type === "drag") {
        dragMoved(this, x, y, extra, (x2, y2, e2) => fireEvent(this, "drag", pointerPayload(this, "drag", x2, y2, dragDeltas(this, e2))));
      } else if (type === "dragEnd") {
        dragEnded();
        this.$pressHome = null;
        this.$freezeHome(false);
      }
      // a modified click on a REAL anchor is the browser's (⌘/Ctrl-click: a new tab,
      // Shift-click: a window) — following it here too would also move this page
      // (issue #42); with no anchor (canvas, GPU, the Mac, an embedded app's `#…`
      // link) the view follows every click, as before
      const m = modifiersNow();
      if (type === "click" && this.link !== "" && !((m.meta || m.ctrl || m.shift || m.alt) && this.$surface?.hasNativeLink?.() === true)) {
        const app = this.$root as unknown as { followLink?: (ref: string, replace?: boolean) => void };
        app?.followLink?.(this.link, this.replace);
      }
    });
  }

  /** Re-derive the surface's input wiring — the pusher for attributes that
   *  GRANT interest by their value (`link`; a post-attach handler install goes
   *  through here too). Idempotent: attach-time flush and this call converge
   *  on the same sink/wants pair. */
  $rewireInput(): void {
    const s = this.$surface;
    if (s === null) return;
    const sink = this.$inputSink();
    if (sink !== null) s.setInput(sink, this.$inputWants());
    // A linked view reads as a link: the pointer affordance, unless the author
    // set an explicit cursor. (The DOM path also gets this from the realized
    // anchor; canvas gets it only from here.)
    if (this.cursor === "") s.setCursor(this.link !== "" ? "pointer" : "");
  }

  /** What the ROUTER needs to know about this view's declared handlers to
   *  arbitrate gestures for it (input.ts HitTarget): whether it answers
   *  double-clicks (so its single click waits out the double window), holds,
   *  or the raw touch family (so the whole multi-finger stream is delivered and
   *  nothing is interpreted). Declaration IS the opt-in — no configuration. */
  private $inputWants(): InputWants {
    const self = this as unknown as Record<string, unknown>;
    const has = (t: string): boolean => typeof self[handlerName(t)] === "function";
    return {
      wantsDoubleClick: has("doubleClick"),
      wantsHold: has("hold"),
      wantsTouch: TOUCH_TYPES.some(has),
      wantsPinch: PINCH_TYPES.some(has),
      wantsDrag: has("dragStart") || has("drag") || has("dragEnd"),
      wantsMove: has("pointerMove"),
      takesClicks: has("click") || has("doubleClick") || has("hold") || this.link !== "",
      wantsWheel: has("wheel"),
      claimAxis: this.claim,
      wantsContext: has("contextMenu"),
    };
  }

  /** Stand up the draw method as a tracked, re-recording computation. */
  private $bindDraw(): void {
    this.$drawing = new Constraint(
      `${declareName(this)}.draw`,
      // The box arrives as THUNKS so `d.w`/`d.h` register a dependency only when
      // the body actually reads one (draw.ts) — a drawing that ignores its size
      // must not re-record on every resize.
      // A drawing no one can see goes QUIET: hidden (it or an ancestor), it does
      // not re-record when what it reads changes — it reads only whether it is
      // shown, and records once when it is. A mask's stencil is the exception:
      // the renderer reads its drawing while it is hidden.
      () => this.$drawingQuiet() ? QUIET_DRAWING : record((d) => this.draw!(d), () => this.width, () => this.height, () => declareName(this)),
      // Constraint is deliberately untyped across compute→apply (reactive.ts);
      // this apply's input is exactly its compute's output.
      (list) => { if (list !== QUIET_DRAWING) { this.$surface?.setDrawing(list as DisplayList, this); noteEffect(); } },
      1
    );
    this.$drawing.owner = this;
    this.$drawing.run();
    // A drawing has a RESOLUTION, and the resolution it should have is the
    // composed scale it is seen at — which is the apparentScale fact, delivered
    // at rest. The facts arm on tracked reads and a drawing does not read its
    // own scale, so arm here: a drawn view keeps its feed, and the surface
    // learns its density through setRasterScale (backend.ts).
    this.$armVisibility();
  }

  /** Hidden — this view or one above it — and no mask's stencil: no one sees
   *  this drawing, so it is not re-recorded (a tracked read of each `visible`
   *  on the way up, so showing it records it). */
  $drawingQuiet(): boolean {
    if (this.$maskUsers !== null && this.$maskUsers.size > 0) return false;
    for (let n: unknown = this; n instanceof View; n = n.parent) if (!n.visible) return true;
    return false;
  }

  /** Re-record right now — the explicit half of draw-on-invalidation (the
   *  attribute-driven half is the recording's own tracked reads). Also the
   *  entry point for a draw method assigned after attach. */
  $invalidateDraw(): void {
    if (this.$drawing !== null) this.$drawing.run();
    else if (this.draw && this.$surface !== null) this.$bindDraw();
  }

  /** Realize the `clip` slot across the seam (the pusher and flush both land
   *  here). Both modes are set explicitly on every apply, so a switch between
   *  the forms — true → a Shape path → false — never leaves two clips
   *  fighting. Pre-attach (surface null) it is a no-op; flush replays it once
   *  the surface exists.
   *    - `true`  → the backend BOX-clip mode (setBoxClip): clip to the view's
   *      own rounded box, tracked by the backend as it animates — and with
   *      CONTAINMENT semantics (backend.ts): children parked beyond the box
   *      contribute no scrollable overflow and cannot be focus-scrolled into
   *      view. No derive needed — the backend reads the box at use time.
   *    - a Shape string → that path, straight to the backend (shape-clip,
   *      paint + hit only);
   *    - false / null   → no clip. */
  $applyClip(clip: string | boolean | null): void {
    if (this.$surface === null) return; // pre-attach: flush will replay this
    this.$surface.setBoxClip(clip === true);
    this.$surface.setClip(typeof clip === "string" ? clip : null);
  }
}

/** The one composed-transform pusher (scale + rotation about a shared
 *  pivot): any of the four attributes re-pushes both seam calls, so a
 *  backend keeps a single transform and never sees a half-updated pivot. */
/** A filter list at the seam is null when empty — a backend keys "none" on null. */
const nullIfEmpty = (l: readonly import("./value.js").Filter[]): readonly import("./value.js").Filter[] | null => (l.length === 0 ? null : l);

/** A bound moved: a constraint over the scale asks again (what it wants may now be
 *  reachable — 5 under a max raised from 2 to 3 is 3), and a written scale is held anew. */
const reholdScale = (v: View): void => {
  const o = ownerOf(v, "scale") as { run?: () => void } | null;
  if (o !== null && typeof o.run === "function") o.run();
  else setBound(v, "scale", v.scale);
};
const pushTransform = (v: View): void => {
  const s = v.$surface;
  if (s === null) return;
  // one matrix at the seam (graphics-pass.md §5); a backend without the
  // matrix member still gets the similarity pair — the seam table says which
  if (s.setTransform !== undefined) {
    s.setTransform(v.$localTransform(), v.pivotX, v.pivotY);
    if (s.setTransform3D !== undefined) s.setTransform3D(leavesPlane(v) ? spec3DOf(v, v.parent instanceof View ? v.parent : null) : null);
    return;
  }
  s.setScale(v.scale, v.pivotX, v.pivotY);
  s.setRotation?.(v.rotation, v.pivotX, v.pivotY);
};

/** The `scrolls` axis-enum pusher, shared by View and the App's own default
 *  (`"y"` — the App's scroller is the page; the backend realizes the root's
 *  regime as the browser's own scroll). */
/** A PADDED SCROLLER'S RANGE, for a renderer that cannot derive it (backend.ts
 *  setContentExtent — the DOM, whose absolutely placed children leave the end
 *  inset out of the browser's scrollable overflow): the view's own content
 *  extent, insets included, pushed while it both scrolls and has padding. One
 *  constraint per such view, none for any other. */
const PADDED_RANGE = new WeakMap<View, Constraint>();
function syncPaddedRange(v: View): void {
  const s = v.$surface;
  if (s?.setContentExtent === undefined) return;
  const want = v.scrolls !== "none" && !insetIsZero(v.padding);
  const k = PADDED_RANGE.get(v);
  if (want && k === undefined) {
    const c = new Constraint(`${declareName(v)}.paddedRange`,
      () => [v.contentWidth, v.contentHeight] as const,
      (wh) => { const [w, h] = wh as readonly [number, number]; v.$surface?.setContentExtent?.(w, h); }, 1);
    PADDED_RANGE.set(v, c);
    onDiscard(v, () => c.dispose());
    c.run();
  } else if (!want && k !== undefined) {
    k.dispose();
    PADDED_RANGE.delete(v);
    s.setContentExtent(null, null);
  }
}

const pushScrolls = (v: View, ax: string): void => {
  setBound(v, "$scrollsOn", ax !== "none");   // the kernel's numeric mirror (native visibility rule)
  syncPaddedRange(v);
  // optional-called: a minimal host/mock surface may omit the scroll seam
  const scrolling = (a: boolean) => { v.$scrollingChanged(a); };
  v.$surface?.setScroll?.(ax === "y" || ax === "both", (y) => { v.scrollY = y; }, scrolling);
  if (ax === "y" || ax === "both") installScrollAnchor(v);
  v.$surface?.setScrollX?.(ax === "x" || ax === "both", (x) => { v.scrollX = x; }, scrolling);
  // opening (or closing) a scroll axis changes whether this view takes the
  // pointer — the same rewire a late `link` or `tooltipLabel` triggers
  v.$rewireInput();
  // …and whether its pinned children ride its frame
  for (const c of v.children) if (c instanceof View && c.ignoreScroll) c.$surface?.setIgnoreScroll?.(c.$pinsToFrame());
};

/** visibleRect's rest state — one frozen instance, so an off-screen view's
 *  slot never churns (rectEqual gates the writes besides). */
export const EMPTY_RECT: { x: number; y: number; width: number; height: number } = Object.freeze({ x: 0, y: 0, width: 0, height: 0 });
const rectEqual = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean =>
  a === b || (a != null && b != null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

defineAttributes(View, {
  // Position is authored in the parent's CONTENT coordinates and realized in
  // its box coordinates: the leading inset is added here, once, on the way to
  // the seam (positionLead; flush does the same at attach). Writing the
  // parent's `padding` re-pushes every child through the same call.
  x: { def: 0, push: (v, n) => v.$surface?.setX(n + v.$positionLead("x")) },
  y: { def: 0, push: (v, n) => v.$surface?.setY(n + v.$positionLead("y")) },
  width: { def: 0, push: (v, n) => { if (n < 0) noteNegativeSize(v, "width"); v.$surface?.setWidth(n); } },
  height: { def: 0, push: (v, n) => { if (n < 0) noteNegativeSize(v, "height"); v.$surface?.setHeight(n); } },
  // THE CONTENT BOX (declared above). Three consequences, and the reactive
  // graph carries two of them by itself: every constraint that reads the
  // content box — a percent, a layout's place(), auto-extent — tracked this
  // slot and re-runs. What it cannot carry is the REALIZED position of
  // children whose own x/y did not change, so the pusher re-pushes them; and
  // the backends' own scroll extents, which get the inset across the seam.
  padding: { def: 0, push: (v: View, p: Inset) => {
    // the axis totals, for the kernel's content-box reads (declared above) —
    // the auto-extent rule among them, which adds this view's inset
    // — derived from `padding`, so a runtime write: a plain assignment here
    // counted as a touch, and every padded row of a windowed list became
    // "user state" the reconciler may never recycle
    const [t, r, b, l] = insetSides(p);
    setBound(v, "$insetX", l + r);
    setBound(v, "$insetY", t + b);
    for (const c of v.children) if (c instanceof View) c.$repushPosition();
    v.$surface?.setPadding?.(p);
    syncPaddedRange(v);
  } },
  // the names this app exposes to its host (islands.md); a program sets a
  // literal list, and the host reads each through `exposed(name)`
  exposes: { def: Object.freeze([]) },
  $insetX: { def: 0 },
  $insetY: { def: 0 },
  // KERNEL-FACING MIRRORS AND OUTPUTS (kernel.md; the native visibility rule):
  // `$scrollsOn` mirrors `scrolls !== "none"` as a number the kernel can read;
  // the vis* cells are the rule's outputs, delivered to the public facts by
  // the JS delivery rule (at-rest buffering intact). Not language surface.
  $scrollsOn: { def: false },
  $visOn: { def: true }, $visScale: { def: 1 }, $visX: { def: 0 }, $visY: { def: 0 }, $visW: { def: 0 }, $visH: { def: 0 },
  /** 1 = the kernel computed the facts; 0 = a 3D transform on the chain: the JS walk owns them. */
  $visMode: { def: 1 },
  fill: { def: null, push: (v, f) => v.$surface?.setFill(f), equal: fillEqual },
  cornerRadius: { def: 0, push: (v, r) => v.$surface?.setCornerRadius(r) },
  stroke: { def: null, push: (v, st) => v.$surface?.setStroke(st), equal: strokeEqual },
  shadow: { def: null, push: (v, sh) => v.$surface?.setShadow(sh), equal: shadowEqual },
  visible: { def: true, push: (v, b) => {
    if (v.outsidePress !== "none" || v.scrollBelow !== "none") noteOverlay(v);
    // (the hot path stays one call: deferral's part is its own function)
    if (b && (waitingUnderCount > 0 || isDeferred(v.$surface))) showDeferring(v);
    else v.$surface?.setVisible(b);
    // Un-hiding re-arms the measurement veto for every rich flow underneath
    // (location.md §0.5.3): a flow inside a display:none subtree measured 0,
    // and its TRUE height arrives only after this flip, through the backend's
    // ResizeObserver. Until it does, an anchored reveal into this subtree
    // would land against a half-built page (§12.1's warm-arrival race) — so
    // each flow reports pending, and the retained intent holds. Deferred
    // backends only: a synchronous backend's heights were right while hidden.
    if (b) markRichPending(v);
  } },
  // the visibility facts (declared above): defaults for a page never fed;
  // the ONE feed arms at the first tracked read of any of the three
  // (onTrack — pay-per-use), backend-fed where the backend has page context,
  // runtime-computed everywhere else
  onScreen: { def: true, onTrack: (v: View) => v.$armVisibility() },
  visibleRect: { def: EMPTY_RECT, equal: rectEqual, onTrack: (v: View) => v.$armVisibility() },
  apparentScale: { def: 1, onTrack: (v: View) => v.$armVisibility() },
  ignoreLayout: { def: false, push: (v) => { const p = v.parent; if (p instanceof View) p.$childrenMutated(); } },
  // `equal` keeps it out of the kernel table, whose slot is a boolean OR a number:
  // a bound weight (`flexes = { :n }`) landed there as `true`
  flexes: { def: false, push: (v) => { const p = v.parent; if (p instanceof View) p.$childrenMutated(); }, equal: (a, b) => a === b },
  shrinks: { def: false, push: (v) => { const p = v.parent; if (p instanceof View) p.$childrenMutated(); } },
  minWidth: { def: 0 },
  maxWidth: { def: 0 },
  minHeight: { def: 0 },
  maxHeight: { def: 0 },
  ignoreClip: { def: false, push: (v, b: boolean) => v.$surface?.setIgnoreClip?.(b) },
  direction: { def: "inherit", push: (v, d: string) => v.$surface?.setDirection?.(d) },
  ignoreScroll: { def: false, push: (v, b: boolean) => v.$surface?.setIgnoreScroll?.(b && v.$pinsToFrame()) },
  opacity: { def: 1, push: (v, o) => v.$surface?.setOpacity(o) },
  cursor: { def: "", push: (v, c: string) => v.$surface?.setCursor(c) },
  pointerEvents: { def: "", push: (v, c: string) => v.$surface?.setPointerEvents(c) },
  // Scale + rotation + pivot ride one transform at the seam: any of the four
  // re-pushes the combined value (transform + transform-origin on the DOM).
  // setScale always accompanies setRotation so a backend can keep ONE
  // composed transform without ordering questions.
  // a constraint's scale lands in the kernel's table without passing the write path's hold
  // (attributes.ts write): one outside minScale/maxScale is held here, before it is shown
  scale: { def: 1, push: (v, k) => {
    const lo = (v as View).minScale, hi = (v as View).maxScale;
    if (typeof k === "number" && ((hi != null && k > hi) || (lo != null && k < lo))) { setBound(v, "scale", hi != null && k > hi ? hi : lo); return; }
    pushTransform(v as View);
  } },
  // a bound that moves holds the scale it now excludes (attributes.ts write, the one door)
  minScale: { def: null, push: (v, _b) => reholdScale(v as View) },
  maxScale: { def: null, push: (v, _b) => reholdScale(v as View) },
  pivotX: { def: 0, push: pushTransform },
  pivotY: { def: 0, push: pushTransform },
  // unset: the middle of the box, read live (no rule per view); set: where
  // `center` puts this view's middle (bind.ts alignRule, the layouts' align)
  centerX: { def: null as unknown as number, defBinding: function (this: unknown) { return (this as View).width / 2; }, push: (v) => v.$centerMoved("x") },
  centerY: { def: null as unknown as number, defBinding: function (this: unknown) { return (this as View).height / 2; }, push: (v) => v.$centerMoved("y") },
  rotation: { def: 0, push: pushTransform },
  rotateX: { def: 0, push: pushTransform },
  rotateY: { def: 0, push: pushTransform },
  translateZ: { def: 0, push: pushTransform },
  backface: { def: "visible", push: pushTransform },
  // the eye: a change re-projects every child that leaves its plane
  perspective: { def: 0, push: (v) => { v.$surface?.setPerspective?.(v.perspective); for (const c of v.children) if (c instanceof View && c.$is3D()) pushTransform(c); } },
  scaleX: { def: 1, push: pushTransform },
  scaleY: { def: 1, push: pushTransform },
  skewX: { def: 0, push: pushTransform },
  skewY: { def: 0, push: pushTransform },
  // optional-chained (the ignoreScroll pattern): backends adopt independently,
  // and the seam table (test/seam.test.mjs) says which have.
  blendMode: { def: "normal", push: (v, b: string) => v.$surface?.setBlend?.(b) },
  imageRendering: { def: "smooth", push: (v, m: string) => v.$surface?.setScaling?.(m) },
  backdrop: { def: null, push: (v, b: FilterValue) => v.$surface?.setBackdrop?.(nullIfEmpty(filterList(b))), equal: backdropEqual },
  visualFilter: { def: null, push: (v, f: FilterValue) => v.$surface?.setFilter?.(nullIfEmpty(filterList(f))), equal: filtersEqual },
  mask: { def: null, push: (v, m: Mask | null) => v.$applyMask(m) },
  paintsIn: { def: null, push: (v) => v.$paintHostChanged() },
  outsidePress: { def: "none", push: (v) => noteOverlay(v) },
  scrollBelow: { def: "none", push: (v) => noteOverlay(v) },
  focusable: { def: false },
  restoresFocusTo: { def: null },
  focusScope: { def: "none" },
  // Accessibility: every default is null or a string, so none of these takes a
  // slot in the kernel's per-view block (attributes.ts — only number and
  // boolean defaults do); a view that leaves them unset stores nothing.
  // A role is fixed for the view's life: written while the view is built (a
  // class's, then its use site's), never after (accessibility.md §3.2).
  ...((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) ? {
    accessibilityRole: { def: "none", push: ROLE_LOCK },
    // a name that arrives after the view attached (one that starts empty) is said
    // from then on: the annotator takes the view now, as it would have at attach
    accessibilityLabel: { def: "", push: (v) => {
      if ((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) && annotator !== null && v.accessibilityLabel !== "" && v.$surface !== null) annotator(v);
    } },
    accessibilityHint: { def: "" },
    // hidden from a screen reader after it attached: the annotator takes it then.
    // Unset is null, not false, so it takes no slot in every view's block
    accessibilityHidden: { def: null, push: (v) => {
      if ((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) && annotator !== null && v.accessibilityHidden && v.$surface !== null) annotator(v);
    } },
    accessibilityError: { def: "" },
    accessibilityRequired: { def: false },
    accessibilityLive: { def: "off" },
    accessibilityValue: { def: null },
    accessibilityMin: { def: null },
    accessibilityMax: { def: null },
    accessibilityStep: { def: null },
    accessibilityValueText: { def: "" },
    accessibilityChecked: { def: null },
    accessibilityPressed: { def: null },
    accessibilitySelected: { def: null },
    accessibilityActiveItem: { def: null },
    accessibilitySort: { def: "none" },
    accessibilityCurrent: { def: "none" },
    accessibilityMultiselectable: { def: false },
    accessibilityLevel: { def: null },
    accessibilityExpanded: { def: null },
    accessibilityPosInSet: { def: null },
    accessibilitySetSize: { def: null },
  } : {}),
  // `anchor` — the view's name in the reveal namespace (location.md §6). A stored
  // slot the reveal walk reads after settle; "" = not an anchor. No push: it has
  // no surface effect. (Materializes §6's "named view"; heading slugs are the rest.)
  anchor: { def: "" },
  // `link` — the view IS a link to this reference (location.md §0): "#name" in-app,
  // anything else out through `openURL`. "" = not a link (no interest, no focus
  // stop, nothing for the crawl). Interest derives from it exactly as from declared
  // handlers (inputSink) — the `tooltipLabel` precedent — so the push REWIRES the surface's
  // input when the value changes (empty↔non-empty flips interest itself).
  link: { def: "", push: (v) => {
    v.$rewireInput();
    // a link's name: what it is to a screen reader, else the label it shows
    const named = (typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) ? v.accessibilityLabel : "";
    v.$surface?.setLink?.(v.link, named || ((v as unknown as { label?: string }).label ?? ""));
    // a link bound after the view attached is named then (a link's name is its text)
    if ((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) && annotator !== null && v.link !== "" && v.$surface !== null) annotator(v);
  } },
  // `replace` — this link overwrites the current history entry instead of pushing
  // (location.md §0.5.6): fine-grained movement WITHIN a place (a deck's arrows),
  // not movement between places. Read by App.followLink when the link is followed.
  replace: { def: false },
  // `shows` — this view manifests the named location (location.md §0.4). The slot
  // stores the name for the registry and introspection; the VISIBILITY it implies
  // is lowered to a `visible` binding at instantiation (instantiate.ts), so the
  // hit walk, focus traversal, and auto-extent all see it through the one channel.
  shows: { def: "" },
  clip: { def: null, push: (v, c) => v.$applyClip(c) },
  // Scroll container: the axis enum wires the backend's native scroll per
  // declared axis and feeds the user's offsets back into `scrollY`/`scrollX`
  // (plain reactive writes — no push, so they never echo to the surface;
  // reads drive fades/reveals).
  scrolls: { def: "none", push: pushScrolls },
  tooltipLabel: { def: "" },
  defaultPlacement: { def: "" },
  // FACTS (schema readOnly): the backend mirrors the platform's offset IN
  // (setScroll's callback); a program cannot write them — the checker refuses
  // an assignment and an Animator alike, naming the verbs. The push survives
  // for the RUNTIME's own writes (`scrollTo` lands a finite request in the
  // model before the surface clamps it); on a mirrored value it is inert, the
  // surface already holding that number. A scroller that wants to move itself
  // calls its verb — `strip.scrollToX(x, { duration, easing })` — a request
  // to THIS scroller only (scrollIntoView is axis-blind and walks ancestors,
  // which is how a strip reveal once vertically scrolled its hosting island).
  scrollY: { def: 0, push: (v, y: number) => v.$surface?.scrollToY?.(y) },
  claim: { def: "both" },
  scrollX: { def: 0, push: (v, x: number) => v.$surface?.scrollToX?.(x) },
  // the declared start (applied once at attach / after first layout) and the
  // in-motion fact — read-only, fed by the platform
  scrollStartY: { def: 0 },
  scrollStartX: { def: 0 },
  userScrolling: { def: false },
  scrollAnchor: { def: "content" },
  hideScrollbars: { def: false, push: (v, b: boolean) => v.$surface?.setScrollbar?.(!b) },
  // The text face / rich-text / iconSize / theme values are provided, not View
  // slots — they live with the text leaves, Icon, and Control (attributes.ts
  // providedDefault). A container that sets one PROVIDES it: an undeclared set
  // becomes an instance-slot provision.
  layout: {
    def: null,
    // The install/uninstall side of the slot: detach the old arrangement
    // (releasing its ownership of child positions), stand up the new one over
    // the children present now. instantiate assigns it after the tree is
    // linked; a runtime swap goes through this same one path.
    push: (v, l) => {
      INSTALLED.get(v)?.();
      INSTALLED.delete(v);
      if (l !== null) { INSTALLED.set(v, l.attachTo(v)); LAYOUT_NODE.set(v, l as unknown as Node); }
      else LAYOUT_NODE.delete(v);
    },
  },
});

/** The view whose `datapath = { }` compute is currently running, if any. A
 *  `:path` island in that body reads through the walk below — and must
 *  resolve against the cursor the slot EXTENDS, never the one it defines
 *  (bindDatapath's rule, applied to the island form). Without the skip,
 *  `datapath = { :detail }` reads its own half-written cursor on re-run and
 *  oscillates (null ↔ cursor) until the cycle guard trips. */
let cursorDefining: Node | null = null;
export function withCursorDefining<T>(view: Node, fn: () => T): T {
  const prev = cursorDefining;
  cursorDefining = view;
  try {
    return fn();
  } finally {
    cursorDefining = prev;
  }
}

/** The cursor in effect at `node`: the nearest ancestor-or-self datapath
 *  (language §9 — "descendants read fields relative to it"). Each level's
 *  slot is a tracked read, so a cursor appearing, changing, or clearing
 *  ANYWHERE on the chain wakes exactly the reads below it. */
export function inheritedCursor(node: Node | null): Cursor | null {
  for (let n = node; n !== null; n = n.parent) {
    if (n !== cursorDefining) {
      const dp = n.datapath;
      if (dp !== null) return dp;
    }
  }
  return null;
}

/** Deliver `event` to `view`'s handler, if it has one — a method named
 *  `on<Event>` (instantiate installs language members; a TS subclass may
 *  simply define one). No propagation: the event belongs to exactly the view
 *  it fires on (Decisions §R5). Handlers are the sanctioned home of writes —
 *  whatever this call mutates rides the R4 scheduler: one settle, one frame. */
/** The focus service's teardown hook, registered by focus.ts. Kept as a seam so
 *  view.ts never imports focus.ts (one-directional import, no cycle); called at
 *  the top of discard() so focus moves off a subtree before it is torn down
 *  (docs/system-design/input.md §mutation during traversal). */
/** bind.ts's answer to a `centerX`/`centerY` that changed (View.$centerMoved) —
 *  a seam, so view.ts never imports bind.ts. */
/** What a view asks of the native text element riding it (native-text.ts's NativeHost). */
export interface NativeHostLike {
  flushed(s: Surface): void;
  focusChanged(focused: boolean): void;
  contentExtent(size: "width" | "height"): number;
}
/** Finds the native text element a view carries, registered by native-text.ts — so a
 *  build with no text field never carries it. */
let nativeTextHook: ((view: View) => NativeHostLike | null) | null = null;
export function setNativeTextHook(fn: (view: View) => NativeHostLike | null): void {
  nativeTextHook = fn;
}
let centerMovedHook: ((view: View, axis: "x" | "y") => void) | null = null;
export function setCenterMovedHook(fn: (view: View, axis: "x" | "y") => void): void {
  centerMovedHook = fn;
}

let focusDiscardHook: ((view: View) => void) | null = null;
export function setFocusDiscardHook(fn: (view: View) => void): void {
  focusDiscardHook = fn;
}
/** A view about to be unlinked and discarded (a replicated row whose record
 *  went): focus, if it is inside, notes the place while the view still has
 *  one, so the next Tab starts there and not at the top. */
export function focusLeaving(view: View): void {
  focusDiscardHook?.(view);
}

/** The focus service's default for a key a view's handlers left alone (the
 *  base `onKeyDown`), registered by focus.ts — the same one-way seam. */
/** One class layer's `keyBindings` (key-bindings.md): the attribute as written
 *  and the `classroot` it was written against. A view's layers are kept use
 *  site first, then each class body from the leaf down (instantiate.ts). */
export interface KeyLayer { attr: { value: unknown }; croot: View | null }

let keyDefaultHook: ((view: View, e: unknown) => void) | null = null;
export function setKeyDefaultHook(fn: (view: View, e: unknown) => void): void {
  keyDefaultHook = fn;
}

/** The `focused` fact (every view): the focus service reports each change
 *  here, and only the views that lost and gained focus re-derive — a cell per
 *  view that has been read, so a program that never reads it pays nothing. */
let FOCUSED: View | null = null;
const focusedCells = new WeakMap<View, Cell>();
export function noteFocused(now: View | null, byKeyboard = false): void {
  const old = FOCUSED;
  if (old === now) return;
  FOCUSED = now;
  if (old !== null) focusedCells.get(old)?.changed();
  if (now !== null) focusedCells.get(now)?.changed();
  // what holds focus, at each level: the views around the old focus and the new
  for (const end of [old, now]) for (let v: View | null = end; v !== null; v = holderOf(v)) containsCells.get(v)?.changed();
  FOCUS_MOVED.changed();
  // a tip shows for the keyboard's focus as for the pointer's hover, and goes when it leaves
  if (old !== null && old.tooltipLabel !== "") Tooltips.out(old);
  if (now !== null && byKeyboard && now.tooltipLabel !== "") Tooltips.over(now);
}
// ── the focus facts: containsFocus, and the App's focusedView, focusGeometry
// and tooltipRequest — states read as any attribute is, where a placed relay
// once handed them to a handler

/** The view a view sits in, across a hosted program's island. */
function holderOf(v: View): View | null {
  if (v.parent instanceof View) return v.parent;
  const host = (v as unknown as { $hostIsland?: View | null }).$hostIsland ?? null;
  return host instanceof View ? host : null;
}
const containsCells = new WeakMap<View, Cell>();
/** Any focus move: what an App's focusedView reads. */
const FOCUS_MOVED = new Cell();
export function readContainsFocus(v: View): boolean {
  let c = containsCells.get(v);
  if (c === undefined) {
    const cell = (c = new Cell());
    containsCells.set(v, cell);
    onDiscard(v, () => { cell.free(); containsCells.delete(v); });
  }
  c.track();
  for (let n: View | null = FOCUSED; n !== null; n = holderOf(n)) if (n === v) return true;
  return false;
}
function programOf(v: View): View { let n = v; while (n.parent instanceof View) n = n.parent; return n; }
export function readFocusedView(app: View): View | null {
  FOCUS_MOVED.track();
  return FOCUSED !== null && programOf(FOCUSED) === app ? FOCUSED : null;
}
let GEOMETRY: { readonly root?: unknown } | null = null;
const GEOMETRY_MOVED = new Cell();
/** The focus service hands the focused control's live outline here (focus.ts). */
export function noteFocusGeometry(g: { readonly root?: unknown } | null): void {
  // the follower re-reports an outline on every settle that might have moved it;
  // the fact changes only when the outline did, so a watcher hears one change per move
  if (g !== null && GEOMETRY !== null && sameFields(g, GEOMETRY)) return;
  GEOMETRY = g;
  GEOMETRY_MOVED.changed();
}
function sameFields(a: object, b: object): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}
/** The focus service's follower runs only while something wants the outline:
 *  the first read of focusGeometry asks for it (focus.ts provides the ask). */
let wantGeometry: (() => void) | null = null;
export function provideGeometryDemand(fn: () => void): void { wantGeometry = fn; }
export function readFocusGeometry(app: View): unknown {
  if (wantGeometry !== null) { const w = wantGeometry; wantGeometry = null; w(); }
  GEOMETRY_MOVED.track();
  FOCUS_MOVED.track();
  return FOCUSED !== null && programOf(FOCUSED) === app ? GEOMETRY : null;
}
let TIP: { readonly root?: unknown } | null = null;
const TIP_MOVED = new Cell();
let tipWired = false;
export function readTooltipRequest(app: View): unknown {
  if (!tipWired) { tipWired = true; Tooltips.onTooltip((e) => { TIP = e as typeof TIP; TIP_MOVED.changed(); }); }
  TIP_MOVED.track();
  return TIP !== null && (TIP.root === app || (TIP.root instanceof View && programOf(TIP.root) === app)) ? TIP : null;
}

function readFocused(v: View): boolean {
  let c = focusedCells.get(v);
  if (c === undefined) {
    const cell = (c = new Cell());
    focusedCells.set(v, cell);
    // the cell goes with its view: a WeakMap lets the Cell go, but its kernel
    // cell stays until freed (2026-11-01: every focusable row a chat app
    // rebuilt kept one)
    onDiscard(v, () => { cell.free(); focusedCells.delete(v); });
  }
  c.track();
  return FOCUSED === v;
}

/** The auto-extent, marked (reactive.ts isAutoExtent). */
function markExtent(k: Constraint): Constraint { k.isAutoExtent = true; return k; }

/** A node's address for an error message: its authored-name path up the tree
 *  (`app.pulse.card`), or its class when anonymous. Cheap, and built only once
 *  a handler has already thrown. */
export function nodeLabel(n: Node): string {
  const parts: string[] = [];
  let cur: Node | null = n;
  for (let i = 0; cur !== null && cur.parent !== null && i < 12; i++, cur = cur.parent) {
    parts.unshift(authoredName(cur) ?? (i === 0 ? declareName(cur) : "…"));
  }
  return "app" + (parts.length > 0 ? "." + parts.join(".") : "");
}

export function fireEvent(view: Node, event: string, ...args: unknown[]): void {
  // typed at Node, not View: an event is a handler lookup on the instance, and
  // the faceless tier has a lifecycle too (a plain Node fires `init`)
  // `init` is the moment a node is LIVE for the change event: boot's own
  // first values are not changes (reactive.ts / attributes.ts write)
  if (event === "init") {
    // `init` is the moment a node is LIVE for the change event: the values it
    // tracks are read once here to seed, so boot's own first values are not
    // changes (change-event.ts trackNode).
    (view as unknown as { $live?: boolean }).$live = true;
    const names = (view as unknown as { trackChanges?: unknown }).trackChanges;
    if (Array.isArray(names) && names.length > 0) trackNode(view, names.map((x) => String(x)));
  }
  const h = (view as unknown as Record<string, unknown>)[handlerName(event)];
  if (typeof h === "function") {
    // A throwing handler is LOUD and ATTRIBUTED, never fatal: the settle it
    // fired in must survive (field report 2026-08-21 — a throwing onInit
    // surfaced nothing across four console reads). The handler's name and the
    // node's address are the two facts the console was missing.
    noteOrigin(`${handlerName(event)} on ${nodeLabel(view)}`, view);
    const p = profileHook, t0 = p !== null ? (p.begin(), performance.now()) : 0;
    try {
      (h as (...a: unknown[]) => void).call(view, ...args);
    } catch (e) {
      console.error(`[Declare] ${handlerName(event)} on ${nodeLabel(view)} threw: ${(e as Error)?.message ?? e}`, e);
      noteFailure("handler", `${handlerName(event)} on ${nodeLabel(view)}`, String((e as Error)?.message ?? e));
    } finally {
      if (p !== null) p.spent("handler", `${handlerName(event)} on ${nodeLabel(view)}`, performance.now() - t0);
    }
  }
}

/** Resolve a reveal anchor name against a settled tree (location.md §6). One
 *  preorder pass builds the namespace: named views (`anchor` attr) first, then
 *  heading slugs (duck-typed: a TextFlow exposes `anchorSlugs()`/`revealAnchor()`),
 *  each in document order, with `-2`/`-3` suffixes on duplicate names — so the
 *  namespace is flat and every name unique, views winning a tie. Returns the reveal
 *  action for `name` (which reports whether it actually revealed — false before the
 *  target is attached/rendered, so the caller keeps holding the intent), or null
 *  when the name is not present in the tree at all. */
/** Re-arm the rich-measurement veto for every flow under `v` — the visible
 *  pusher's half of the §0.5.3 hold (see rich-text.ts measurePending). Duck-
 *  typed to avoid a view→markdown import cycle; deferred backends only. */
function markRichPending(v: View): void {
  const walk = (n: Node): void => {
    const f = n as unknown as { measurePending?: boolean; $surface?: { deferredRichMeasure?: boolean } | null };
    if (typeof f.measurePending === "boolean" && f.$surface?.deferredRichMeasure === true) f.measurePending = true;
    for (const c of n.children) walk(c);
  };
  walk(v);
}

/** Any rich flow in the tree still awaiting its settled measurement? The
 *  reveal HOLDS while true (location.md §0.5.3) — tree-wide on purpose: a
 *  reveal's landing depends on every flow above the target in document order,
 *  and "which flows sit between" is exactly the geometry that isn't settled
 *  yet. Conservative, cheap (only runs while an intent is held), and false
 *  everywhere on synchronous backends — headless stays first-call (§0.11).
 *  A hidden view's flows are passed over: hidden, a view takes no part in its
 *  parent's layout, so its measurement moves no target — and a flow measures
 *  only once shown, so counting it would hold every reveal while it hides. */
function anyRichPending(root: View): boolean {
  let pending = false;
  const walk = (n: Node): void => {
    if (pending) return;
    if (n instanceof View && !n.visible) return;
    if ((n as unknown as { measurePending?: boolean }).measurePending === true) { pending = true; return; }
    for (const c of n.children) walk(c);
  };
  walk(root);
  return pending;
}

/** One resolved anchor: the target VIEW (for a heading slug, the view hosting
 *  the flow it renders in) and the default landing — the scroll. resolveReveal
 *  fires one or hands the other to a declared onArrive. */
interface AnchorHit { view: View; fire: () => boolean }

function findAnchor(root: View, name: string): AnchorHit | null {
  // The reveal inset (location.md §0.5.4): fixed chrome the landing must
  // clear, one app-wide knob, threaded to both target kinds.
  const inset = (root as unknown as { revealInset?: number }).revealInset ?? 0;
  const views: { base: string; view: View; fire: () => boolean }[] = [];
  const slugs: { base: string; view: View; fire: () => boolean }[] = [];
  // A target that is not SHOWN — itself or an ancestor `visible = false` —
  // is not a landing: a section gated on data that has not arrived exists,
  // attached, hidden, at a provisional y. Firing at it would "succeed" and
  // consume the intent while the page is still empty. Hold instead; the
  // intent fires when the gate opens, like a target awaiting its surface.
  const shown = (v: View): boolean => {
    for (let n: View | null = v; n !== null; n = n.parent instanceof View ? n.parent : null) if (!n.visible) return false;
    return true;
  };
  const walk = (n: Node): void => {
    if (n instanceof View) {
      if (n.anchor !== "") { const v = n; views.push({ base: v.anchor, view: v, fire: () => { if (v.$surface === null || !shown(v)) return false; v.scrollIntoView("start", false, inset); return true; } }); }
      const flow = n as unknown as { anchorSlugs?: () => string[]; revealAnchor?: (s: string, inset?: number) => boolean };
      if (typeof flow.anchorSlugs === "function" && typeof flow.revealAnchor === "function") {
        for (const s of flow.anchorSlugs()) slugs.push({ base: s, view: n, fire: () => shown(n) && flow.revealAnchor!(s, inset) });
      }
    }
    for (const c of n.children) walk(c);
  };
  walk(root);
  const seen = new Map<string, number>();
  for (const c of [...views, ...slugs]) {
    const n = (seen.get(c.base) ?? 0) + 1;
    seen.set(c.base, n);
    const key = n === 1 ? c.base : `${c.base}-${n}`;
    if (key === name) return { view: c.view, fire: c.fire };
  }
  return null;
}

/** The application root — the single visible tree at the top (OpenLaszlo's
 *  `<canvas>`). R0 treats it as the root View; it fills its host by default and
 *  carries the app's reactive environment (host extent, scroll, pointer). */
/** Tell the kernel where View's slots sit (once, at the first arm — the
 *  kernel loads asynchronously, after this module) and give it the dpr cell. */
let viewLayoutSent = false;
export function viewLayoutReady(): boolean {
  if (viewLayoutSent) return true;
  if (!kernelLoaded()) return false;
  const K = kernel();
  const layout: Record<string, number> = {};
  for (const f of ["x", "y", "width", "height", "visible", "scale", "scaleX", "scaleY", "rotation", "skewX", "skewY", "pivotX", "pivotY",
                   "scrollX", "scrollY", "ignoreScroll", "$scrollsOn", "rotateX", "rotateY", "translateZ", "$visOn", "$visScale", "$visX", "$visY", "$visW", "$visH", "$visMode", "ignoreClip"]) {
    const i = slotIndex(View, f);
    if (i < 0) return false;   // a slot is not numeric on this build: the kernel path stays off
    layout[f] = i;
  }
  K.viewLayout(layout);
  const dpr = K.addCell(0, false);
  K.table[dpr] = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  K.viewDprCell(dpr);
  viewLayoutSent = true;
  return true;
}

/** The person's accessibility preferences, as the host reports them. */
export interface AccessibilitySettings {
  readonly reduceMotion: boolean;
  readonly increaseContrast: boolean;
  readonly reduceTransparency: boolean;
  readonly textScale: number;
}
const NO_SETTINGS: AccessibilitySettings = Object.freeze({ reduceMotion: false, increaseContrast: false, reduceTransparency: false, textScale: 1 });

/** The host's size an App starts from, set by the boot for the build it is
 *  about to run (boot.ts renderProgram, buildProgram's `host`): a program's
 *  first evaluation then reads the window's size, not 0 — so an arrangement, a
 *  fetch or an ad sized by width is right the first time rather than worked out
 *  for a zero-width screen and redone. The runtime's own feed (wireEnvironment)
 *  takes over at mount. */
let startingHost: { width: number; height: number } | null = null;
export function withStartingHost<T>(size: { width: number; height: number } | null, build: () => T): T {
  const was = startingHost;
  startingHost = size;
  try { return build(); } finally { startingHost = was; }
}

export class App extends View {
  /** The view that holds keyboard focus in this program, or null. */
  get focusedView(): View | null { return readFocusedView(this); }
  /** The focused control's live outline — what a focus ring follows — or null. */
  get focusGeometry(): unknown { return readFocusGeometry(this); }
  /** The tooltip a view in this program is asking for now, or null. */
  get tooltipRequest(): unknown { return readTooltipRequest(this); }
  constructor() {
    super();
    if (startingHost !== null && startingHost.width > 0) {
      this.hostWidth = startingHost.width;
      this.hostHeight = startingHost.height;
    }
  }
  /** At build, when the boot knows the host's size: an unset width and height
   *  START at the host's (a runtime write — not a binding, not the program's
   *  own); attach binds them to the host as ever. `own`: what the program sets. */
  $bindStartingExtent(own: ReadonlySet<string>): void {
    if (this.hostWidth <= 0) return;
    for (const size of ["width", "height"] as const) {
      if (own.has(size) || isSet(this, size) || ownerOf(this, size) !== null) continue;
      setBound(this, size, size === "width" ? Math.max(this.hostWidth, this.minWidth) : Math.max(this.hostHeight, this.minHeight));
    }
  }
  /** The app's language travels with its root surface from the start. */
  protected override $flush(s: Surface): void {
    super.$flush(s);
    s.setLanguage?.(this.language);
    // the page's extent as it stands: the rule that keeps it (bindPageScroll)
    // pushes only on change, and an App laid out before its surface existed
    // (its size known at build) has nothing left to change
    s.setPageExtent?.(this.$drawnExtentOf("width"), this.$drawnExtentOf("height"));
  }
  /** onReady — the boot transaction's close, DELIVERED (schema.ts App
   *  events): boot is the one settle with no app handler anywhere in it, so
   *  its close cannot be asked for inline (afterSettle) and must arrive as an
   *  event. Registered at attach — the join point of every render path
   *  (mounted, headless, native) — and fired at the close of the FIRST settle
   *  after it: tree standing, constraints wired, geometry computed, nothing
   *  painted, so what the handler writes is in the first frame the user sees.
   *  Once per App instance; an embedded island's App gets its own. */
  private $readyDelivered = false;
  override $attach(backend: RenderBackend, parentSurface: Surface | null, before: Surface | null = null): void {
    super.$attach(backend, parentSurface, before);
    if (!this.$readyDelivered) {
      this.$readyDelivered = true;
      afterSettle(() => fireEvent(this, "ready"));
      // the program has its room from here: sizes noted before it did are judged now
      afterSettle(judgeNegativeSizes);
    }
  }

  /** `hostWidth`/`hostHeight` — the App's enclosing extent (the window at top
   *  level, the container element when embedded), fed by the runtime at mount
   *  (index.ts). READ-ONLY intrinsics (schema.ts marks them so; a set is a
   *  compile error) — the App's own `width`/`height` DEFAULT to them (bindExtent
   *  below), so the common app just fills, and a size that is a function of the
   *  host (aspect-locked, "as large as fits") reads them: `width = { Math.min(
   *  hostWidth, hostHeight * 1.6) }`. Parallels View's `contentWidth`/
   *  `contentHeight` — a box's size defaults to a read-only extent, content for a
   *  view, host for the App. `scrollY`/`pointer*` are the app's scroll+pointer
   *  environment, also fed at mount. */
  declare hostWidth: number;
  declare hostHeight: number;
  declare scrollY: number;
  declare pointerX: number;
  declare pointerY: number;
  declare pointerHovering: boolean;
  /** True while a pointer (mouse button or touch) is down anywhere in the app —
   *  the press half of the interaction intrinsics (interaction.ts); fed at mount
   *  like the pointer coordinates. Read-only to user code. */
  declare pointerDown: boolean;
  /** True while the free pointer is over a native text-editing surface (a text
   *  input / textarea / contenteditable — e.g. an editable HTML island). A
   *  custom app cursor reads it to YIELD to the I-beam over a text field:
   *  `cursor: View [ visible = { !classroot.pointerOverText } ]`. */
  declare pointerOverText: boolean;
  /** The OS color-scheme preference (`prefers-color-scheme: dark`), fed live by
   *  the runtime. Theme an app off it: `fill = { app.systemDark ? 0x0B141B : 0xFFFFFF }`
   *  or drive a `theme` record from it. Read-only to user code. */
  declare systemDark: boolean;
  /** The person's accessibility preferences, fed live by the host: `reduceMotion`,
   *  `increaseContrast`, `reduceTransparency`, and `textScale` (1 until a host
   *  supplies it). Read below the App as `provided("accessibilitySettings")`. */
  declare accessibilitySettings: AccessibilitySettings;
  /** Is the page this app lives on visible? The browser's Page Visibility fact
   *  (boot.ts wireVisibility feeds it; the native host feeds the same slot from
   *  its occlusion signal). Ambient motion gates itself on it —
   *  `running = { … && app.pageVisible }` — and because clock membership is
   *  constraint-driven, a `Time` (which pauses itself on this fact) leaving empties the frame loop: a hidden
   *  page books nothing. Read-only to user code; schema.ts has the caveats
   *  (Safari does not report window occlusion). */
  declare pageVisible: boolean;
  /** Whether the app fills the screen — read it to follow the platform (Esc
   *  leaves full screen), write it to enter or leave. */
  declare fullScreen: boolean;
  /** Whether the app holds changes it hasn't saved yet: the host asks before the
   *  app goes while it is true (schema.ts). */
  declare unsavedChanges: boolean;
  /** "Is this device built for touch?" — true when the device's primary pointer
   *  is coarse (`pointer: coarse`): a phone or tablet, keyboard or not. A stable device fact fed
   *  live by the runtime, to size from; a hover reveal keys on `lastPointerType`, and
   *  what follows the pointer on `pointerHovering`. Read-only to user code. */
  declare touchFirst: boolean;

  /** Does this device HAVE a touch digitizer at all (`any-pointer: coarse`)?
   *  True on a phone, a tablet, AND a touch laptop whose primary pointer is a
   *  trackpad — the case `touchFirst` deliberately answers false. Use it for a
   *  hit-target floor (a finger may still arrive), not to switch layout.
   *  Read-only to user code. */
  declare hasTouch: boolean;

  /** Does this device have a mouse, trackpad, or stylus at all (`any-pointer:
   *  fine`)? Both this and `hasTouch` can be true. Read-only to user code. */
  declare hasMouse: boolean;

  /** What the user JUST used: "mouse" | "touch" | "pen", updated live on every
   *  move and press. The honest signal on a hybrid device, where the answer
   *  changes per gesture: reveal hover-only affordances with
   *  `visible = { app.lastPointerType == "mouse" }`. Read-only to user code. */
  declare lastPointerType: string;
  /** How the app meets the device's own chrome (the notch, the home-indicator
   *  bar): `"safe"` (default) letterboxes the app inside the safe region —
   *  the bars wear the app's fill and every inset reads 0; `"cover"` extends
   *  the box edge-to-edge (viewport-fit=cover, patched at mount) and the
   *  `safeTop`…`safeRight` facts carry the real insets for pinned chrome to
   *  place itself with. A fact about the app, read at mount. */
  declare edges: "safe" | "cover";
  /** The safe-area insets, in pixels — live (rotation re-reads them), 0
   *  while letterboxed or on any desktop. Under `edges = cover`, pinned
   *  chrome offsets itself: `y = { app.safeTop }`, a bottom bar reserving
   *  `app.safeBottom` below its buttons. Fed by boot.ts wireSafeArea. */
  declare safeTop: number;
  declare safeBottom: number;
  declare underlapBottom: number;
  declare keyboardHeight: number;
  declare safeLeft: number;
  declare safeRight: number;
  /** The shipping page's over-the-wire size in KB (gzipped) and its Declare
   *  source line count — provided by the host/build (see index.ts note), 0
   *  until set. Reactive reads: a stat bound to them settles when they land. */
  declare $pageWeight: number;
  declare $sourceLines: number;
  /** INTERIM (capabilities.md §7): the two host-fed live-demo channels —
   *  `demoSources` (a name→source map the host seeds every editor from,
   *  host-client.js) and `liveReport` (the last live recompile's rendered
   *  report; "" while the edit compiles clean, the island keeps the last good
   *  render). Reactive slots so bindings on them settle when the host writes;
   *  read-only to user code, typed in the compiler's LANGUAGE_API (scaffold.ts),
   *  never schema attrs. RULED to dissolve into a per-instance `LiveDemo`
   *  class; the app-authored state that once rode alongside (editing /
   *  liveCard / liveSource) is already instance-declared on the demo-hosting
   *  apps. See evals/reports/2026-07-09-language-learnings.md §11–12. */
  declare demoSources: Record<string, unknown>;
  declare liveReport: string;
  /** `location` — the app's slice of the URL, the fragment (docs/system-design/location.md). A
   *  two-way reactive string the host seeds from the URL fragment before first
   *  settle, mirrors outward per settle (one history push per changed settle), and
   *  writes back on back/forward. The app owns the grammar: it reads `app.location`
   *  to derive state (`mode = { app.location.split("/")[0] }`) and writes it to
   *  navigate (`app.location = "why"`). The declared initial is the default — the
   *  fragment is omitted at it (§3). Read-write to user code; schema.ts. */
  declare location: string;
  /** `waypoint` — the STEP: the half of the history coordinate the URL does
   *  not show (the other half of the history entry; `location` is the address
   *  half). The host carries it in the History entry's state object, restores
   *  it on back/forward — a coordinate comes back by traversal, never by
   *  arrival, so a reload starts at the declared initial — and never lets it
   *  near the URL, so it is not shareable and not crawlable, by construction.
   *  The app owns the grammar, same as location. Schema attr; default "". */
  declare waypoint: string;
  /** app→host navigation channel: `openURL(to)` sets it when no host services
   *  are installed, and a polling host opens the URL and clears it to "". A plain
   *  field, not a reactive attribute — nothing in the tree renders from it, and no
   *  Declare source names it: navigation is the CALL, never an observed attribute.
   *  The FALLBACK half of the verb — a host that registered `hostServices` is
   *  called directly instead, and this field never carries. */
  $pendingNav = "";

  /** The host's service table — the app→host VERBS' direct line, installed at
   *  mount by provideHostServices (boot.ts). Per-app, so two embedded apps on
   *  one page each route to their own host, and a foreign page can supply its
   *  own (route `openURL` into an SPA router). A registered service is called
   *  SYNCHRONOUSLY inside the verb — still within the click's transient user
   *  activation, which is what window.open needs. Null = no host registered:
   *  the verb parks its intent on the matching pending* channel for a polling
   *  host. (The mac bridge replaces the `navigate` service wholesale — Bridge.swift — and
   *  reads neither.) */
  $hostServices: { navigate?: (to: string) => void; openWindow?: (to: string) => void; inspect?: (slot: string) => void } | null = null;

  /** The host's line for `fullScreen` (boot.ts wireFullScreen): asked to enter
   *  or leave full screen when the attribute is written. Null in a host that
   *  has none — the attribute then only records what was asked. */
  $fullScreenHost: ((on: boolean) => void) | null = null;
  /** @internal the native host's edited mark, told as `unsavedChanges` changes
   *  (the browser reads the attribute when the page is about to go). */
  $unsavedHost: ((on: boolean) => void) | null = null;

  /** @internal an EMBEDDED tenant's line to its host island (linkIslandTenant
   *  installs it). Null = not linked (a top-level app, or never linked) —
   *  send() says so instead of vanishing. */
  $hostSink: { message(topic: string, payload: unknown): void } | null = null;

  /** @internal an EMBEDDED tenant's host island (linkIslandTenant installs it):
   *  where this program's tree joins its host's, for focus and the keyboard. */
  $hostIsland: View | null = null;

  /** @internal A message from this app's host — an island's `post`, or the
   *  embedding page's `tenant.post` — delivered as onHostMessage({ topic, payload }). */
  $receiveHostMessage(topic: string, payload: unknown): void {
    fireEvent(this, "hostMessage", { topic, payload });
  }

  /** postToHost(topic, payload) — the tenant's message VERB, this app → its host
   *  (an island's onPost, or an embedding page's boot({ onPost })). The other half
   *  of the bridge from the facts: consumed once, ordered, never re-readable — for
   *  "do this", not "this is so" (islands design; the state channel is the
   *  `external` attributes). */
  postToHost(topic: string, payload?: unknown): void {
    if (this.$hostSink === null) { console.warn(`[Declare] app.postToHost("${topic}"): no host is listening (an island, or a page that passed boot({ onPost })) — message dropped`); return; }
    this.$hostSink.message(topic, payload);
  }

  /** openURL(to) — the navigation SERVICE ACTION (capabilities.md §6): the app
   *  leaves for another address. A link or button calls `app.openURL(url)` in an
   *  activation handler; the compiler reads
   *  the call statically (links.ts → `<a href>` in the static extraction), and at
   *  runtime the host opens `to`. DOM-free: bodies never touch window.location, so
   *  navigation rides this channel like `editing` — one clear way, analyzable. */
  openURL(to: string): void {
    if (this.$hostServices?.navigate) { this.$hostServices.navigate(to); return; }
    this.$pendingNav = to;
  }

  /** The reference schemes a link may carry (location.md §0.4) — the shared
   *  predicate lives at the render seam (backend.ts allowedRef), because the
   *  realization path enforces it too: a disallowed scheme never becomes an
   *  href, so copy-link and middle-click — native paths that never enter
   *  follow — stay shut. */
  static allowedRef(ref: string): boolean { return allowedRef(ref); }

  /** The destination part of a location — the runtime strips ITS OWN trailing
   *  `@name` (§6's one shared grammar character); the app never writes the
   *  split. `shows` lowers to a comparison against this (instantiate.ts). */
  destinationOf(loc: string): string {
    const at = loc.indexOf("@");
    return at >= 0 ? loc.slice(0, at) : loc;
  }

  /** The history verb the NEXT location mirror should use (location.md §0.5.6):
   *  "push" (default), or "replace" — set by follow when the link carries
   *  `replace = true`, and by the host itself on traversal/cold arrivals so a
   *  redirect can never mint an entry (no Back loops). Consumed (reset to
   *  "push") by the host at the mirror. A plain field, like pendingNav. */
  $pendingHistoryVerb: "push" | "replace" = "push";

  /** follow(ref) — the ONE operation behind every arrival (location.md §0.5):
   *  a linked view's activation, a rich-text href, a cold URL, back/forward.
   *  Source requests, runtime delivers, destination decides. The app-scoped
   *  hook `onFollowLink(ref) -> ref'` (a user-declared method, §0.6) is applied
   *  ONCE — transform, veto (""), or side-effect; then an external reference
   *  leaves through `openURL`, and a `#…` writes `location`. The anchor
   *  reveal rides the existing retained intent (resolveReveal); an anchorless
   *  arrival seeds the scroll to the top. Re-following the current reference
   *  re-runs the arrival step — no dead clicks. */
  followLink(ref: string, replace = false): void {
    if (!App.allowedRef(ref)) return;
    const hook = (this as unknown as { onFollowLink?: (r: string) => string }).onFollowLink;
    if (typeof hook === "function") {
      const out = hook.call(this, ref);
      if (typeof out !== "string" || out === "") return;
      ref = out;
      if (!App.allowedRef(ref)) return;
    }
    if (!ref.startsWith("#")) { this.openURL(ref); return }
    let loc = ref.slice(1);
    // A BARE NAME may be an anchor (location.md §0.3): the author writes
    // "#story" and never the compound — the destination is DERIVED, here,
    // from the tree itself: the anchored view's nearest `shows` ancestor.
    // (The compiler checked the name against the same registry at build; this
    // is the runtime answering the same question off the live structure, so
    // the two cannot drift.) A name that is no anchor falls through to a
    // plain location write — destinations and computed locations unchanged.
    if (loc !== "" && loc.indexOf("@") < 0 && loc.indexOf("/") < 0) {
      const dest = this.$destinationOfAnchor(loc);
      if (dest !== null) loc = dest === "" ? this.destinationOf(this.location) + "@" + loc : dest + "@" + loc;
    }
    if (replace) this.$pendingHistoryVerb = "replace";
    const same = this.location === loc;
    this.location = loc;
    // Anchorless: the destination starts at its top — the scroll must not
    // inherit the previous view's offset (the toTop discipline, now follow's).
    // With `onArrive` declared, the handler owns that landing instead: the
    // destination view is delivered at the close of this follow's settle —
    // real, placed, sized, nothing painted — resolved then, off the settled
    // tree. Per FOLLOW, not per change of address (§0.5.5, no dead clicks).
    // Anchored: resolveReveal owns the landing (its intent re-arms on the
    // location CHANGE; a same-reference re-follow re-arms it here).
    if (loc.indexOf("@") < 0) {
      if (this.$hasArrive()) afterSettle(() => fireEvent(this, "arrive", this.$destinationView()));
      else this.scrollIntoView("start");
    }
    else if (same) this.$rearmReveal();
  }

  /** The destination gating an anchored view: walk the tree for `anchor ===
   *  name`, then up from it for the nearest `shows`. null = no such anchor
   *  (the name is a destination or a computed location); "" = an anchor
   *  outside any destination (reveal within the current location). */
  private $destinationOfAnchor(name: string): string | null {
    let found: View | null = null;
    const walk = (n: Node): void => {
      if (found !== null) return;
      if (n instanceof View && n.anchor === name) { found = n; return; }
      for (const c of n.children) walk(c);
    };
    walk(this);
    const f = found as View | null;   // assigned in the closure — TS can't see it
    if (f === null) return null;
    for (let v: View | null = f; v !== null; v = v.parent instanceof View ? v.parent : null) {
      if (v.shows !== "") return v.shows;
    }
    return "";
  }

  /** app→host channel for openWindow, exactly like pendingNav: the verb writes
   *  it, the host polls it on the next frame and window.opens (still inside the
   *  click's transient user activation, so it isn't popup-blocked). */
  $pendingOpen = "";

  /** app→host channel for the Inspector (the third of the same shape). A button
   *  calls `app.inspect("run:spring")` naming an island slot — or `""` for this
   *  app itself — and the host opens the Inspector on that subject. A plain
   *  field, not a reactive attribute: nothing renders from it, and no Declare
   *  source reads it. */
  $pendingInspect: string | null = null;

  /** inspect(slot) — the Inspector SERVICE ACTION. `slot` names an embedded
   *  app's island ("run:spring"); omit it to inspect this app. Like openURL(),
   *  the intent rides the service table (or its channel fallback), so a `{ }`
   *  body never touches the document. */
  inspect(slot = ""): void {
    if (this.$hostServices?.inspect) { this.$hostServices.inspect(slot); return; }
    this.$pendingInspect = slot;
  }

  /** openWindow(to) — openURL's NEW-WINDOW sibling (a "View Source" that must
   *  not replace the running app). Same discipline: bodies never touch
   *  `window`, the intent rides the service table (or its channel fallback).
   *  A registered service runs synchronously inside the activation, which is
   *  MORE popup-safe than the old next-frame poll, not less. */
  openWindow(to: string): void {
    if (this.$hostServices?.openWindow) { this.$hostServices.openWindow(to); return; }
    this.$pendingOpen = to;
  }

  /** The reveal intent held from `location`'s trailing `@name` (location.md §6) —
   *  null when the location carries no anchor. Retained across settles until the
   *  name appears in a settled tree; re-armed or cancelled when `location` changes. */
  private $pendingAnchor: string | null = null;
  private $lastRevealLocation: string | null = null;

  /** Resolve the pending `@name` reveal against the current settled tree. The host
   *  calls this after settles — and each frame while an intent is held, so a cold
   *  deep link (`/#guide/22-reach@some-heading`) fires once the DataSource lands and
   *  the heading renders. A location CHANGE re-arms the intent from its trailing
   *  `@name` (a change with no anchor cancels it); a resolved name fires the reveal
   *  and clears the intent. Runtime-side and backend-agnostic — the reveal itself
   *  splits at the surface seam (DOM scrollIntoView / canvas scroll clamp). Returns
   *  the name it revealed this call (else null) — the host ignores it; tests read it. */
  $resolveReveal(): string | null {
    if (this.location !== this.$lastRevealLocation) {
      this.$lastRevealLocation = this.location;
      const at = this.location.indexOf("@");
      this.$pendingAnchor = at >= 0 ? this.location.slice(at + 1) : null;
    }
    const name = this.$pendingAnchor;
    if (name === null || name === "") return null;
    // THE MEASUREMENT VETO (location.md §0.5.3, closing §12.1): while any rich
    // flow's height is provisional — just rendered, or just un-hidden by this
    // very location change — the page's geometry is not the page's geometry,
    // and a reveal that "succeeds" against it lands ~a-viewport wrong and
    // clears the intent. Hold; the flows' measurement callbacks lift the veto
    // within a frame, and the host retries every frame while an intent is
    // held. Synchronous backends never set the flag, so headless (and the
    // pinned first-call contract) are untouched.
    if (anyRichPending(this)) return null;
    const hit = findAnchor(this, name);
    if (hit === null) return null;
    // A declared onArrive REPLACES the built-in landing (the scroll): the
    // platform still resolves the name and waits out data and measurement —
    // only what "showing" means is the handler's. Same readiness gate as the
    // scroll thunk's own (attached surface), same hold-and-retry.
    if (this.$hasArrive()) {
      if (hit.view.$surface === null) return null;
      this.$pendingAnchor = null;
      fireEvent(this, "arrive", hit.view);
      return name;
    }
    // Clear the intent only when the reveal ACTUALLY landed — the name being present
    // in `content` before its element is attached/rendered (the cold-deep-link race)
    // returns false, so we hold and retry next frame.
    if (hit.fire()) { this.$pendingAnchor = null; return name; }
    return null;
  }

  /** Is an `onArrive` handler declared? (Installed by instantiate like every
   *  language member; a TS subclass may simply define one.) Its presence is
   *  the policy switch: declared, the app owns the landing. */
  private $hasArrive(): boolean {
    return typeof (this as unknown as { onArrive?: unknown }).onArrive === "function";
  }

  /** The view an anchorless location lands on: the destination view (`shows`
   *  === the location's destination), or the App itself when no view declares
   *  it (a computed-location family, or the bare ""). Resolved at dispatch
   *  time, off the settled tree. */
  private $destinationView(): View {
    const dest = this.destinationOf(this.location);
    if (dest === "") return this;
    let found: View | null = null;
    const walk = (n: Node): void => {
      if (found !== null) return;
      if (n instanceof View && n.shows === dest) { found = n; return; }
      for (const c of n.children) walk(c);
    };
    walk(this);
    return found ?? this;
  }

  /** @internal the values the host provides, by name (`hostProvided` reads).
   *  Seeded from build's `provides` when there are any, so the app's very
   *  first evaluation — at instantiate, before any settle or link — reads them.
   *  Null in a build without host values (boundary.ts): no read could reach them. */
  readonly $hostValues: BoundaryValues | null = hostValuesFor(SEED_PROVIDES);

  /** The HOST's write: make `value` available to this app under `name` — what
   *  an `app.hostProvided("name", …)` read in the program returns. Called by the
   *  island bridge for each name the island `provides`, by a page embedding
   *  this app (its tenant handle's `provide(…)`, or `boot({ provides })`), and by
   *  the native host for its launch parameters. Internal: the page's door is the
   *  tenant handle, so the name stays the program's. Equality-gated; a change
   *  re-derives every reader. `undefined` withdraws the value (readers fall to
   *  their defaults). Data only — a host never hands over a node. */
  /** A value this program's HOST makes available under `name`: an island's
   *  `provides` name, a page's `tenant.provide(…)`, the native host's launch
   *  parameters. A fact of the program, so it is the App's, read the same from
   *  anywhere: `app.hostProvided("theme", SanFrancisco)`. The default types the
   *  read and stands in when nothing is provided (running standalone, or the
   *  host did not list the name); with no default an absent value throws,
   *  naming it. */
  hostProvided(name: string, fallback?: unknown): unknown {
    const has = arguments.length > 1;
    const hv = this.$hostValues;
    if (hv === null) {
      if (has) return fallback;
      throw new Error(diag`hostProvided("${name}"): this program has no host values`);
    }
    return hv.read(name, has, fallback);
  }

  $provideHostValue(name: string, value: unknown): void {
    if (value === undefined) this.$hostValues?.clear(name);
    else this.$hostValues?.write(name, value);
  }

  /** The value this app exposes under `name` — one of its `exposes` names — or
   *  undefined when it exposes no such name. Behind the page's read (the tenant
   *  handle's `exposed`; an island reads through its own); tracked, so an
   *  `observe` over it follows. */
  $exposed(name: string): unknown {
    const list = (this as unknown as { exposes?: unknown }).exposes;
    if (!Array.isArray(list) || !list.includes(name)) return undefined;
    return (this as unknown as Record<string, unknown>)[name];
  }

  /** The DEFAULT landing, exposed — what the platform does with an arrival
   *  when no `onArrive` is declared: scroll the target into view, honoring
   *  `revealInset` (the App itself starts at its top). A document app that
   *  declares `onArrive` for the extra work composes the scroll back by
   *  calling this — the same move as `tabOrder()` composing `tabDefault()`. */
  reveal(target: View): void {
    if (target === (this as View)) { this.scrollIntoView("start"); return; }
    target.scrollIntoView("start", false, this.revealInset);
  }

  /** Re-arm the reveal intent for the CURRENT location — follow's no-dead-click
   *  rule (§0.5): re-following `#why@story` while already there re-runs the
   *  reveal, which resolveReveal's location-change guard would otherwise skip. */
  $rearmReveal(): void { this.$lastRevealLocation = null; this.$scheduleReveal(); }

  /** The reveal pump — resolveReveal's retry as an ARMED-LIFETIME ticker on the
   *  shared clock. The hosts used to call resolveReveal once per frame for the
   *  life of the page (a standing rAF loop on every page, intent or no intent);
   *  now the runtime owns the wait, because it owns the intent: the pump
   *  enrolls when an `@name` intent arms and leaves the moment it lands or is
   *  cancelled, so an app with no deep link pays zero frames. The per-frame
   *  retry itself is load-bearing — a target's geometry can finish arriving
   *  via browser-async work (an image decode, a rich flow's measurement) that
   *  produces no settle to hook. Perpetual (never holds settleMotion open),
   *  like a Time. A held intent whose anchor never appears keeps the pump
   *  alive — exactly the old loops' behavior, now scoped to the one page that
   *  asked for an anchor. */
  private $pumpOn = false;
  private readonly $revealPump = {
    perpetual: true as const,
    $tick: (): boolean => {
      this.$resolveReveal();
      if (this.$pendingAnchor !== null) return true;
      this.$pumpOn = false;
      return false;
    },
  };

  /** Stop the pump when the app leaves — a held intent must not keep the
   *  frame loop alive past the app (registered once, at first arm). */
  private $pumpRetireHooked = false;
  private $hookPumpRetire(): void {
    if (this.$pumpRetireHooked) return;
    this.$pumpRetireHooked = true;
    onDiscard(this, () => {
      if (this.$pumpOn) { this.$pumpOn = false; sharedClock.remove(this.$revealPump); }
    });
  }

  /** Enroll the pump at the close of the current settle when the location
   *  carries an `@name`. Armed from `location`'s own push (the write IS the
   *  event), from rearmReveal, and once at mount for the cold-arrival seed.
   *  Arms, never resolves: resolution belongs to the pump's frame ticks — and
   *  to any host or test that calls resolveReveal itself (the pinned
   *  first-call contract). A no-anchor location makes this a peek and a no-op. */
  $scheduleReveal(): void {
    afterSettle(() => {
      if (this.location.indexOf("@") >= 0 && !this.$pumpOn) {
        this.$pumpOn = true;
        this.$hookPumpRetire();
        sharedClock.add(this.$revealPump);
      }
    });
  }

  /** Cancel a HELD reveal intent — the user's first scroll or touch takes
   *  ownership of the viewport (location.md §0.5.5, the uncontrolled-editor
   *  rule): a reference SEEDS the scroll position, it never owns it. The host
   *  calls this from its scroll/wheel/touch listeners; a reveal that already
   *  landed cleared the intent itself, so this is a no-op then — which is what
   *  makes the reveal's own scrollIntoView (whose scroll event arrives a tick
   *  later) safe from self-cancellation. */
  $cancelReveal(): void { this.$pendingAnchor = null; }

  /** The host's departure hook (scroll-places.ts): called at the first
   *  `location` or `waypoint` write of a settle — the moment the app leaves
   *  where it was, before anything later in that handler moves the page — so
   *  the host can note where the user was. Null on a host that keeps no
   *  history. */
  $onDepart: (() => void) | null = null;
  private $departArmed = false;
  $departing(): void {
    if (this.$departArmed || this.$onDepart === null) return;
    this.$departArmed = true;
    afterSettle(() => { this.$departArmed = false; });
    this.$onDepart();
  }

  // `minWidth`/`minHeight` are View's range, and here the host is what gives
  // the size: the auto-extent never goes under the floor, so in a narrower
  // host the app holds it and the STAGE pans natively (the page scrolls
  // horizontally at top level; an embedded island scrolls its box). Only the
  // auto-extent honours it; an explicit `width = { … }` is the author's own
  // formula and wins untouched (bindExtent below).
  /** Linking knobs (location.md §0): `revealInset` — pixels of fixed chrome a
   *  reveal must clear (the scroll-margin analogue); `crawlSeeds` — extra
   *  references the extraction crawl seeds beyond the registry. */
  declare revealInset: number;
  declare crawlSeeds: unknown[];

  /** The app's human name — hosts surface it where names go: the page title
   *  (host-client mirrors it per settle, before the location history push so
   *  back/forward entries carry the state's name) and the crawled document's
   *  <title> (the extractor reads the settled value). Author-settable, literal
   *  or constraint; "" (the default) leaves the host's served title alone. */
  declare appName: string;
  declare language: string;

  /** The App's auto-extent is the HOST, not its content: an unset width/height
   *  follows hostWidth/hostHeight (reactive on resize), so the root app fills its
   *  enclosing area with no declaration — the near-universal case. An explicit
   *  `width = …` still wins (isSet skips the derive), and there is no children
   *  guard: the app fills its host even while empty. This is the exact yielding
   *  default the content path uses (View.bindExtent), retargeted from content to
   *  host — so a resize repaints like any dependency. `minWidth`/`minHeight`
   *  floor the derive (tracked reads, so a reactive floor re-applies live). */
  protected $bindExtent(): void {
    let derives = EXTENT.get(this);
    for (const size of ["width", "height"] as const) {
      if (isSet(this, size) || ownerOf(this, size) !== null) continue;
      if (derives === undefined) EXTENT.set(this, (derives = {}));
      derives[size] = bindDerived(this, size, () =>
        size === "width" ? Math.max(this.hostWidth, this.minWidth) : Math.max(this.hostHeight, this.minHeight));
    }
    this.$bindPageScroll();
  }
  /** An App is CLIPPED BY DEFINITION (ruled 2026-07-29): a program owns its
   *  rectangle. The boolean form of `clip` is absorbed here — the per-axis
   *  realization (overflow along a declared scroll axis is the page's range;
   *  overflow along any other axis is out of frame) lives in the backend's
   *  root scroll styling, composed with `scrolls`. A path clip keeps its
   *  paint+hit meaning; `clip = false` is refused at compile time (check.ts). */
  override $applyClip(clip: string | boolean | null): void {
    if (this.$surface === null) return;
    this.$surface.setClip(typeof clip === "string" ? clip : null);
  }

  /** Derive "can the page scroll right now?" from the model — a declared
   *  scroll axis with overflowing content, or a frame the floors hold larger
   *  than the host — and hand it to the root surface (backend.ts
   *  setPageScrollable), which keys the app's gesture default on it: pan
   *  stays with the user exactly when the page has somewhere to go, and
   *  retires (stilling the rubber-band) when it doesn't. Reactive — content
   *  growth, floor changes, and host resizes all re-derive; child mutations
   *  re-run it through childrenMutated like the auto-extent derives. */
  private $pageScroll: Constraint | null = null;
  private $bindPageScroll(): void {
    if (this.$pageScroll !== null) return;
    this.$pageScroll = new Constraint(
      "App.pageExtent",
      () => [this.$drawnExtentOf("width"), this.$drawnExtentOf("height")] as const,
      (wh) => {
        const [w, h] = wh as readonly [number, number];
        this.$surface?.setPageExtent?.(w, h);
      },
      1
    );
    this.$pageScroll.run();
    // it goes with the App: left standing, its closure held the App — and with
    // it every view, record and cell of a discarded program (2026-11-01: one
    // rule per discarded program kept the whole program alive)
    onDiscard(this, () => { this.$pageScroll?.dispose(); this.$pageScroll = null; });
  }

  override $childrenMutated(): void {
    super.$childrenMutated();
    this.$pageScroll?.run();
  }
}

// One shared, frozen empty record for every top-level app's `env` — safe to
// share because hosts REPLACE the record wholesale, never mutate it.
// The interaction module's injected instance test (cycle-free): interaction.ts
// types views structurally; this is the one brand check.
initInteraction((n): n is InteractionView => n instanceof View);

// What moves, sizes, shows, transforms, scrolls or clips a view: each change
// tells the hit walk its reach is stale (interaction.ts markGeometry)
afterPush(View, ["x", "y", "width", "height", "visible", "padding", "$insetX", "$insetY",
  "scale", "scaleX", "scaleY", "rotation", "skewX", "skewY", "pivotX", "pivotY", "rotateX", "rotateY", "translateZ",
  "scrollX", "scrollY", "scrolls", "clip", "ignoreClip", "ignoreScroll", "paintsIn"], () => markGeometry());

defineAttributes(App, {
  // An App SCROLLS BY DEFAULT, and its scroller is the page (ruled
  // 2026-07-29): the App is the outermost view, so its scroll regime is the
  // browser's own — content taller than the frame makes the page itself
  // scroll. Same pusher as View's; the backend realizes the ROOT regime as
  // the document scroll instead of a pane (dom-backend applyScrollStyle).
  // An app whose content fits has nothing to scroll — the fixed window is
  // this default, idle. A calendar-shaped app may state `scrolls = none`.
  scrolls: { def: "y", push: pushScrolls },
  // `revealInset` — the scroll-margin analogue (location.md §0.5.4): fixed
  // chrome (a sticky header) overlaps a reveal target pinned to the viewport
  // top; the reveal lands this many pixels short instead. One knob, app-wide.
  revealInset: { def: 0 },
  // `crawlSeeds` — extra references the extraction crawl seeds beyond the
  // registry (location.md §0.8.2): computed locations worth emitting that no
  // rendered link reaches. An ordinary attribute the extractor reads at t=0.
  crawlSeeds: { def: [] },
  // Stored reactive slots the runtime feeds (index.ts). Read-only to USER code
  // via schema.readOnly (a compile error) — not `readOnly: true` here, which
  // would throw the setter the runtime feed needs. `width`/`height` default to
  // these (bindExtent above).
  hostWidth: { def: 0 },
  hostHeight: { def: 0 },
  scrollY: { def: 0 },
  pointerX: { def: 0 },
  pointerDown: { def: false },
  pointerY: { def: 0 },
  pointerHovering: { def: false },
  pointerOverText: { def: false },
  systemDark: { def: false },
  // the person's accessibility preferences (schema.ts); none, until a host says
  accessibilitySettings: { def: NO_SETTINGS },
  // page visibility (schema.ts) — true until a host reports otherwise, so
  // headless and test mounts that never wire it see a visible page
  pageVisible: { def: true },
  // full screen, both ways: the host feeds it, and a write asks the host
  fullScreen: { def: false, push: (v, on: boolean) => (v as App).$fullScreenHost?.(on) },
  // unsaved work: the native host marks its window (the browser asks on leaving)
  unsavedChanges: { def: false, push: (v, on: boolean) => (v as App).$unsavedHost?.(on) },
  touchFirst: { def: false },
  hasTouch: { def: false },
  hasMouse: { def: true },      // a plain desktop until the profile says otherwise
  lastPointerType: { def: "mouse" },
  // How the app meets the DEVICE'S OWN chrome — a phone's notch/Dynamic Island
  // and home-indicator bar. `safe` (the default) letterboxes the app inside the
  // safe region: the browser keeps the box clear of the system chrome, the
  // letterbox bars wear the app's own `fill`, and every `safe*` inset reads 0 —
  // nothing to handle. `cover` is the edge-to-edge opt-in: the runtime patches
  // `viewport-fit=cover` into the page's viewport meta at mount, the box
  // extends under the system chrome, and the `safeTop`…`safeRight` facts carry
  // the real insets for pinned chrome to place itself with. A fact about the
  // app, read at mount — not a runtime toggle.
  edges: { def: "safe" },
  // The top safe-area inset, in pixels — the notch/status-bar band. 0 while
  // letterboxed (`edges = safe`) and on any desktop; the device's real number
  // under `edges = cover`, live across rotation. Pinned top chrome offsets
  // itself with it: `y = { app.safeTop }`.
  safeTop: { def: 0 },
  // The bottom safe-area inset — the home-indicator band. A pinned bottom bar
  // reserves it BELOW its buttons: `height = { 56 + app.safeBottom }` with the
  // content anchored to the bar's top. 0 letterboxed or on desktop; live.
  safeBottom: { def: 0 },
  // How much of the bottom of `hostHeight` is the browser's own RETRACTABLE
  // chrome. `hostHeight` reaches the true bottom — including the zones a
  // collapsed toolbar has vacated — which is what a full-bleed background
  // wants. Something a finger must REACH wants the other number: this is the
  // band the chrome will re-cover, and the band where a tap summons it back
  // instead of landing on the app. Floating chrome clears both bands at once
  // with `Math.max(app.safeBottom, app.underlapBottom)` — 0 while the
  // browser's bars are shown (nothing is hidden, so nothing is in the way),
  // their height once they retract. Desktop and the native host: always 0.
  underlapBottom: { def: 0 },
  // How much of the window's foot an on-screen keyboard covers: the keyboard
  // leaves `hostHeight` alone (it shrinks only the visual viewport), so a
  // view pinned to the window's foot rises by this to stay in sight while
  // a field is typed in. 0 with no keyboard up, on a desktop and the native host.
  keyboardHeight: { def: 0 },
  // The side safe-area insets — 0 in portrait, the sensor-housing band on one
  // side in landscape (rotation re-feeds all four). Full-width pinned chrome
  // insets both edges: `x = { app.safeLeft }`,
  // `width = { app.width - app.safeLeft - app.safeRight }`.
  safeLeft: { def: 0 },
  safeRight: { def: 0 },
  $pageWeight: { def: 0 },
  $sourceLines: { def: 0 },
  // `location` — the app's URL fragment (docs/system-design/location.md). A stored reactive
  // slot: the host seeds/writes it (deep link, back/forward), the app writes it to
  // navigate, and `{ }` constraints that read it (`visible = { app.location == … }`)
  // re-derive on every change. Default "" so an app that declares no initial keeps
  // a clean URL. NOT readOnly — navigation IS a write from app code. The push arms
  // the reveal pump: a location carrying `@name` is an intent, and the write is
  // the moment it arms (scheduleReveal — no host pumps this per frame anymore).
  location: { def: "", push: (a: App) => { a.$departing(); a.$scheduleReveal(); } },
  // `waypoint` — the history-carried step (schema.ts has the full contract).
  // A stored reactive slot exactly like location, with the opposite visibility:
  // the host mirrors it into the History entry's STATE OBJECT (never the URL)
  // and writes it back on traversal. Default "" = the declared initial step.
  waypoint: { def: "", push: (a: App) => a.$departing() },
  demoSources: { def: {} },
  liveReport: { def: "" },
  // the app's human name (page title etc.) — author-settable, "" = host default
  appName: { def: "" },
  // the language its text is in (BCP 47), said to the host's surface
  language: { def: "en", push: (a: App, l: string) => a.$surface?.setLanguage?.(l) },
});


// THE CHANGE EVENT's delivery (change-event.ts wakes and batches; this module owns
// the handler door).
setChangeDispatcher((node, changed) => { fireEvent(node as Node, "change", { changed }); });

// THE CURSOR READ (node.ts holds the seam; the walk lives here because it is a
// fact about views). `inheritedCursor` climbs from ANY node — so a Spring two
// levels inside an AnimatorGroup resolves to the same view its siblings do —
// and a node with no cursor above it reads null, exactly as a view without a
// datapath does.
provideCursorWrite((node, segs, v) => {
  const owner = cursorOwner(node);
  if (owner === null) return;
  const cursor = owner.datapath!;
  // a row whose record has left the dataset writes nowhere — never into the
  // record that has taken its place
  const at = rowPlace(owner, cursor);
  if ("path" in at) cursor.data.set([...at.path, ...segs], v);
});
provideCursorRead((node, path) => {
  const owner = cursorOwner(node);
  if (owner === null) return null;
  const cursor = owner.datapath!;
  // a row reads its own record, wherever the last structural change left it
  const at = rowPlace(owner, cursor);
  // a computed key arrives as its value: a number is an index, anything else a name
  const plan = typeof path === "string" ? splitPath(path)
    : (path as readonly unknown[]).map((sg) => typeof sg === "number" ? { i: sg } : typeof sg === "object" && sg !== null ? sg : String(sg)) as PathSeg[];
  // Pure-name plans ride the currency walk (today's read, coercing —
  // `:rows.length` stays live); a plan with selectors evaluates per RFC 9535
  // (select.ts), the B3 surface.
  if (!("path" in at)) {
    // gone from the dataset: the record reads as it last was
    let v: unknown = at.rec;
    for (const sg of plan) {
      if (typeof sg !== "string" || v === null || typeof v !== "object") return null;
      v = (v as Record<string, unknown>)[sg];
    }
    return v === undefined ? null : v;
  }
  standOnPlace(owner, cursor);
  if (plan.every((sg) => typeof sg === "string")) {
    const v = cursor.data.read([...at.path, ...(plan as string[])]);
    return v === undefined ? null : v;
  }
  return selectValue(cursor.data, at.path, plan);
});

/** The node whose datapath is the cursor in effect at `node` (inheritedCursor's walk). */
function cursorOwner(node: Node | null): Node | null {
  for (let n = node; n !== null; n = n.parent) {
    if (n !== cursorDefining && n.datapath !== null) return n;
  }
  return null;
}

/** Is this view disabled — a declared `disabled` that is true (hovered/pressed). */
function isDisabled(v: View): boolean { return (v as unknown as { disabled?: unknown }).disabled === true; }

/** The nearest scroller at or above `v` that the USER is scrolling now, or null
 *  (scrollIntoView's request goes to that scroller, so it waits on it). */
function userScrolling(v: View): View | null {
  for (let n: unknown = v; n instanceof View; n = n.parent) if (n.userScrolling) return n;
  return null;
}
