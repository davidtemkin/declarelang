import { Node } from "./node.js";
export declare function provideBuiltProbe(p: (v: View) => boolean): void;
export declare function provideAnnotator(a: (v: View) => void): void;
export declare const ROLE_LOCK: (v: View) => void;
import { type Backdrop, type BoxStroke, type Fill, type FilterValue, type Inset, type Mask, type Radius, type Shadow } from "./value.js";
import { type RenderBackend, type Surface } from "./backend.js";
type ViewCreator = (root: View, tag: string, parent: View, props?: Record<string, unknown>) => View;
export declare function provideViewCreator(fn: ViewCreator): void;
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
export declare function provideInlineViewHost(fn: (root: Node) => InlineViewHost | null): void;
/** The class table for the program `v` belongs to, or null (no program). */
export declare function inlineViewHost(v: View): InlineViewHost | null;
import { type DrawContext } from "./draw.js";
import { Cell, Constraint } from "./reactive.js";
import { type Affine } from "./affine.js";
import { type AttrType } from "./value.js";
import { type BoundaryValues } from "./boundary.js";
import type { Attr, LinkTarget } from "./parser.js";
import { type Cursor } from "./data.js";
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
export { onDiscard } from "./node.js";
/** Is this view's replicated content currently windowed? The UNTRACKED read,
 *  for the layout kernel (its pass suspends while windowing owns placement)
 *  and other internals that must not subscribe. */
export declare function isWindowedBlock(v: View): boolean;
/** The tracked read behind `View.virtualized`. */
export declare function readVirtualized(v: View): boolean;
export declare function markWindowedBlock(v: View, on: boolean): void;
export declare function provideVisibleRows(fn: (v: View) => {
    first: number;
    last: number;
}): void;
/** Did a replication make this view (one of its rows)? Untracked. */
export declare function isReplica(v: View): boolean;
/** The tracked read behind `View.rowIndex`. */
export declare function readRowIndex(v: View): number;
export declare function setRowIndex(v: View, index: number): void;
/** A hosted program is leaving (its island unlinks): every view of it painting
 *  in another view — a menu open in its host's window — leaves that view's
 *  listing and comes home, so nothing of the program stays in the host. */
export declare function withdrawPaintGuests(root: View): void;
export declare function markEvicting(v: View): void;
/** A retired subtree RECYCLED onto a new member (replicate.ts departure
 *  recycling) can retire again when that membership ends. */
export declare function clearRetiredTree(v: View): void;
/** The values an App constructed during one build starts with (build's
 *  `provides`): set around that instantiate by withHostProvides (starting-host.ts). */
export { withHostProvides } from "./starting-host.js";
export declare function fireRetireTree(v: View): void;
/** Fire the membership-anchored `init` down an EXISTING subtree — the
 *  RECYCLED-instance arrival (replicate.ts): a live row re-pointed at a
 *  record whose presence episode is new fires that MEMBER's init without a
 *  reconstruction, the exact mirror of suppressInit on a rebuilt member
 *  whose episode continues. Parent-first, like construction's own order. */
export declare function fireInitTree(v: View): void;
/** Why a waiting view came in — counted for tooling and tests, so a reader
 *  that brings in what nobody sees shows up as a number. */
export type MaterializeReason = "shown" | "settled" | "needed-below" | "stencil" | "travel";
/** How many views attached on a stand-in, how many came in (by reason), and
 *  how many of those came in while still hidden — brought in by a reader
 *  that needs the surface, the cost the deferral exists to avoid — and how
 *  many held a surface detached under a waiting ancestor instead. */
export declare function deferralStats(): {
    deferred: number;
    came: Record<MaterializeReason, number>;
    hiddenCame: number;
    detached: number;
};
/** The deferral invariant, over a tree: no view the user can see waits on a
 *  stand-in, and every shown view's element sits inside its parent's (a
 *  surface the view no longer holds would sit elsewhere). Returns one line
 *  per problem. Tests call it; a dev build reports it at a settle's close. */
export declare function deferralProblems(root: View): string[];
export declare function contentCellOf(v: View): Cell;
/** The length a view's layout reports changed: its content size's readers run. */
export declare function contentChanged(v: View): void;
export declare class View extends Node {
    /** The navigation target the compiler's link extraction (links.ts) found for
     *  this instance's activation handler — stamped by instantiate from the source
     *  element's `link`. Read only by the static extractor (static-html.ts) to wrap the
     *  subtree in `<a href>`; undefined for all but the handful of navigable views. */
    $navLink?: LinkTarget;
    x: number;
    y: number;
    width: number;
    height: number;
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
    $scrollsOn: boolean;
    $visOn: boolean;
    $visScale: number;
    $visX: number;
    $visY: number;
    $visW: number;
    $visH: number;
    $visMode: number;
    /** The names this app EXPOSES to whatever hosts it — its own attributes,
     *  read by a host island's `exposed(…)` or a page's `app.exposed(…)`. */
    exposes: readonly string[];
    padding: Inset;
    /** @internal The inset TOTALS, one per axis (left+right, top+bottom) — the
     *  content box as two numeric slots, so a kernel expression can read it the
     *  way it reads any other slot (`parent.$insetX`). Maintained by `padding`'s
     *  push below; authored nowhere. */
    $insetX: number;
    $insetY: number;
    /** What paints this view's box: a solid Color (null = paint nothing) or a
     *  Gradient — the ruled `fill` slot, subsuming the retired backgroundColor. */
    fill: Fill;
    /** The painted box's corner radius (0 = square). Shapes the PAINT only —
     *  clipping stays the explicit `clip` attribute (the recorded lean). */
    cornerRadius: Radius;
    /** A border drawn INSIDE the box (never layout); null = none. One Stroke
     *  borders all four sides; four — [top, right, bottom, left], clockwise from
     *  the top, `null` for a bare side — border them one at a time. */
    stroke: BoxStroke;
    /** The box's drop shadow (cast by the border box, CSS semantics — never
     *  painted under the box itself); null = none. */
    shadow: Shadow | null;
    visible: boolean;
    opacity: number;
    /** Opt out of the parent's LAYOUT (this child owns its own position; the
     *  arrangement skips it) — the decoration/overlay case. */
    ignoreLayout: boolean;
    /** Take a share of the room the parent's layout leaves along its flow
     *  axis: the layout sizes this child along the flow (height in a column,
     *  width in a row); across the flow it is aligned like any other child.
     *  `true` is a weight of 1; a number weights the share (2 takes twice what
     *  1 does); `false` or 0 does not flex. A `Spacer` is an empty view that
     *  flexes. */
    flexes: boolean | number;
    /** Keep the size the content gives along the parent's flow, and give some
     *  of it up when the run is too long for the room — down to `minWidth`
     *  (`minHeight` in a column), in proportion to the size. */
    shrinks: boolean;
    /** The range a size the layout gives this child stays in — a flexing
     *  share, a stretch, a shrink. 0 = no limit. */
    minWidth: number;
    maxWidth: number;
    minHeight: number;
    maxHeight: number;
    /** Opt out of the parent's CLIP (outside the parent's frame this child
     *  still paints and still hits) and of its auto-extent — frame chrome that
     *  straddles the frame. Parent-scoped: ancestors' clips still apply. */
    ignoreClip: boolean;
    /** Opt out of the nearest enclosing SCROLL regime: this child rides the
     *  scroll frame (the window at the page altitude, the pane's frame inside a
     *  `scrolls` view) and contributes nothing to the scroll range. The fixed
     *  header, the pinned toolbar, the overlay layer. */
    ignoreScroll: boolean;
    direction: "inherit" | "ltr" | "rtl" | "auto";
    /** The pointer cursor while over this view (a CSS cursor keyword —
     *  "ew-resize", "col-resize", "pointer", …; "" = inherit). Meaningful on
     *  views that take input: the sink is the hit target on both backends. */
    cursor: string;
    /** "none" makes this view and its subtree transparent to the pointer, so
     *  presses fall through to whatever is behind (an overlay's rule). "" /
     *  "auto" = the normal behaviour. */
    pointerEvents: string;
    /** Uniform paint-only scale about (pivotX, pivotY), the view's own
     *  coordinates (default the top-left corner); 1 = no transform. Spring it for
     *  zoom effects — it never affects layout, exactly like opacity. */
    scale: number;
    /** The range `scale` stays in — `minWidth`/`maxWidth` for a scale: a scale written or
     *  computed outside it is held at the nearer bound. How the scale changes (a pinch,
     *  buttons) is the program's; this says only how far it may go, and tells the
     *  checking tools how large what is inside can become. null = no bound. */
    minScale: number | null;
    maxScale: number | null;
    pivotX: number;
    pivotY: number;
    /** Where this view's center is, in its own coordinates — the point that
     *  `x = center` and a layout's `align = center` put on the middle of the
     *  room. Unset, the middle of the box (`width / 2`, `height / 2`); a view
     *  whose visual middle is elsewhere says where (TextLabel: the middle of its
     *  capitals). Read it like any fact: `y = { parent.height / 2 - centerY }`. */
    centerX: number;
    centerY: number;
    /** Rotation in DEGREES, clockwise, about (pivotX, pivotY) — paint-only,
     *  like `scale`, whose pivot it shares (scale-then-rotate, one documented
     *  order). Layout never rotates; hit-testing follows the visible result
     *  through the inverse transform. */
    rotation: number;
    /** Per-axis scale (multiplied with the uniform `scale`) and skew in
     *  degrees — the affine completion of the transform (graphics-pass.md §5).
     *  `scaleY = 0.2` squashes a card to a sliver without changing its width;
     *  `skewX = 12` shears it. Same pivot, same one-geometry rule. */
    scaleX: number;
    scaleY: number;
    skewX: number;
    skewY: number;
    /** The third dimension (graphics-pass.md §6): rotations about X and Y in
     *  degrees and a push along Z, about the pivot, projected through the
     *  PARENT's `perspective` (0 = orthographic). `backface = hidden` hides a
     *  view showing its back. Paint and the hit walk agree (projective.ts). */
    rotateX: number;
    rotateY: number;
    translateZ: number;
    perspective: number;
    backface: "visible" | "hidden";
    /** Does this view leave its plane? */
    $is3D(): boolean;
    /** This view's paint transform as one matrix, local → parent (before the
     *  view's own x/y): what every reader composes and inverts. */
    $localTransform(): Affine;
    /** The compositing operator this view LANDS with against what has already
     *  painted beneath it within the nearest isolating ancestor (compositing.md
     *  §4.1 — the App root, a group-opacity subtree, a scroller's content
     *  group, an island boundary; plain containers are transparent to
     *  blending). `normal` = plain painting. A blending view blends as a unit,
     *  children included; paint only — hit testing and focus never change. */
    blendMode: "normal" | "multiply" | "screen" | "overlay" | "darken" | "lighten" | "colorDodge" | "colorBurn" | "hardLight" | "softLight" | "difference" | "exclusion" | "hue" | "saturation" | "color" | "luminosity" | "plusLighter";
    /** How what is painted inside this view — its images and drawings, and its
     *  descendants' — looks when shown larger or smaller. `smooth` blends
     *  neighbouring pixels; `pixelated` shows every pixel as a solid block, a
     *  drawing's pixels being one to each unit of the view, so pixel art stays
     *  sharp under any scale above it. The whole subtree follows, as it follows
     *  a transform; paint only — hit testing and focus never change. */
    imageRendering: "smooth" | "pixelated";
    /** The frost (`frost(radius, saturation?)`; null = none): what has already
     *  painted beneath this view, sampled through a blur within the view's own
     *  painted shape — the view's `fill` then paints OVER the frosted sample,
     *  the platform-material shape. Paint only, never input. */
    backdrop: Backdrop | null;
    /** The view's own painted subtree, filtered as a group (graphics-pass.md
     *  §1): one filter or a list — `blur(3)`, `[blur(2), brightness(0.8)]`,
     *  `shadow(…)` for a shadow of the group's alpha, `tint(c)` for the group's
     *  alpha in one colour. Lengths in view units. Paint only, never input. */
    visualFilter: FilterValue;
    /** A soft alpha mask (graphics-pass.md §2): a gradient's alpha over the
     *  box, or a stencil view (`mask = { stencil }`) whose painted alpha,
     *  placed by its own x/y inside this box, masks the subtree. Applied after
     *  clip, before opacity. Paint only, never input. */
    mask: Mask | null;
    /** Where the view paints when not in its parent (planes.md §3.1): its surface
     *  is hosted in this view's, its x/y are in this view's frame, and it is hit
     *  there. null = its parent. */
    paintsIn: View | null;
    /** What a press, and a scroll, aimed past this view do while it is shown —
     *  an overlay's input policy (planes.md §8.1, outside.ts). */
    outsidePress: string;
    scrollBelow: string;
    /** Views masked BY this one (it is their stencil) — re-pushed when this
     *  view attaches, since a stencil declared after (or inside) the masked
     *  view has no surface at the masked view's own push. */
    private $maskUsers;
    /** Push the mask to the seam; a stencil rides as the live view itself. */
    $applyMask(m: Mask | null): void;
    /** Which axes of interior overflow this view scrolls — `"none"` (the View
     *  default), `"y"`, `"x"`, or `"both"`. Overflow along a declared axis
     *  becomes scroll range; along any other axis it is out of frame. */
    scrolls: "none" | "y" | "x" | "both";
    /** The axis a declared drag claims (`claim = x | y | both`; D8 RULED —
     *  claim-surface.md's axis-scoped drag claim). Read into InputWants at
     *  attach; `both` is the whole-gesture claim drags always had. */
    claim: "both" | "x" | "y";
    /** The tooltip text (planes.md tier 1 — one attribute at the use site). A
     *  non-empty tip wires this view's hover into the Tooltips service; the
     *  auto-included Tooltip singleton renders it. "" = no tip. */
    tooltipLabel: string;
    defaultPlacement: string;
    scrollY: number;
    scrollX: number;
    /** @internal The offset the PLATFORM last reported — never the eager write a
     *  `scrollTo` makes to scrollY. Where a restored place is confirmed
     *  (scroll-places.ts). Unset until the platform has reported. */
    $shownY?: number;
    $shownX?: number;
    scrollStartY: number;
    scrollStartX: number;
    userScrolling: boolean;
    scrollAnchor: string;
    /** A scrolling view that draws no scrollbars, on either axis (default false); it scrolls
     *  the same. */
    hideScrollbars: boolean;
    /** Keyboard focus (planes.md §13). `focusable` = a tab stop (`true`), or `quiet`:
     *  held only where the program puts focus, never a stop; `focusScope` = what
     *  Tab does at this view's edge (`none` | `stop` | `capture` | `region` | `modal`).
     *  Traversal order is the tree, overridable per view by a `tabOrder()` method.
     *  `restoresFocusTo` = where focus goes when the view that had it, inside this
     *  one, goes away (focus-place.md). */
    focusable: boolean | "quiet";
    restoresFocusTo: View | null;
    focusScope: string;
    /** Accessibility (accessibility.md §3): the role, a contract checked by name
     *  and type (a11y-roles.ts), and the facts roles read — every one unset (null,
     *  or "") until a class binds it, and stored nowhere until then. */
    accessibilityRole: string;
    accessibilityLabel: string;
    accessibilityHint: string;
    accessibilityHidden: boolean | null;
    accessibilityError: string;
    accessibilityRequired: boolean;
    accessibilityLive: string;
    accessibilityValue: number | null;
    accessibilityMin: number | null;
    accessibilityMax: number | null;
    accessibilityStep: number | null;
    accessibilityValueText: string;
    accessibilityChecked: boolean | null;
    accessibilityPressed: boolean | null;
    accessibilitySelected: boolean | null;
    /** The item inside this composite the keyboard is on, while focus stays on the
     *  composite (a menu's highlighted row, a list's active row, a field's suggestion). */
    accessibilityActiveItem: View | null;
    /** Which way the column this header heads is sorted: "none", "ascending" or "descending". */
    accessibilitySort: "none" | "ascending" | "descending";
    /** Where the person is, among views of its kind: "page", "step", "location", "date", "time", "item", or "none". */
    accessibilityCurrent: "none" | "page" | "step" | "location" | "date" | "time" | "item";
    /** Whether more than one of this list's, grid's or tree's items can be selected at once. */
    accessibilityMultiselectable: boolean;
    accessibilityLevel: number | null;
    accessibilityExpanded: boolean | null;
    accessibilityPosInSet: number | null;
    accessibilitySetSize: number | null;
    anchor: string;
    /** The linking triple (location.md §0): `link` — this view IS a link to the
     *  reference ("" = not a link); `replace` — following it overwrites the
     *  current history entry; `shows` — this view manifests the named location
     *  (its visibility is lowered to a `visible` binding at instantiation). */
    link: string;
    replace: boolean;
    shows: string;
    /** Clip the subtree (paint AND hit-test). Two forms on one slot: a Shape
     *  string clips to that SVG path (view-local coordinates); the boolean
     *  box-clip `true` clips to the view's own box (0,0,width,height), tracking
     *  width/height reactively so it follows an animating height every frame
     *  (tabslider-gaps.md gap 1); false/null = no clip. */
    clip: string | boolean | null;
    /** How this view arranges its children (language §5: a reactive slot, not
     *  a child and not a container type); null = none — absolute x/y. Written
     *  as the member `layout: SimpleLayout [ … ]`; assigning swaps the live
     *  arrangement (the pusher below), so the doc's "swap it" is a plain
     *  write. Purely model-side: the strategy's constraints move children, and
     *  those pushes cross the seam — the slot itself never does. */
    layout: LayoutStrategy | null;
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
    draw?: (d: DrawContext) => void;
    /** The enclosing class instance — the node this view was *written* inside
     *  (a named class's root, or the App root, whose whole tree is the
     *  anonymous App class, language §5/§11): a class-body child points at its
     *  class instance; a class instance itself (and any use-site child) points
     *  at the OUTER scope, since its element is written in the outer body.
     *  Structure, like `parent` — set once by instantiate, not reactive. Null
     *  on the root and on hand-built trees. */
    classroot: View | null;
    /** This view's handle on the render backend — null until attached. */
    $surface: Surface | null;
    /** The backend this view attached on — what lets a view that arrives
     *  AFTER attach (a replicated instance, R8) realize itself into the live
     *  tree. Null until attached. */
    $backend: RenderBackend | null;
    /** The draw method's standing recording (null until one exists). Phase 1:
     *  it re-records only after value constraints settle, so a draw body
     *  always sees consistent attributes. @internal read by the visibility
     *  feed, which lands a drawing's resolution (visibility.ts). */
    $drawing: Constraint | null;
    /** Realize this view and its subtree on a backend: create the surface,
     *  flush the current visual state across the seam, parent it (before
     *  `before` when the tree is mutating mid-list — R8; null appends), and
     *  recurse. This is the substrate-agnostic render pass — View touches only
     *  the Surface API. After this, the attribute setters push changes to the
     *  live surface one Surface call at a time. */
    $attach(backend: RenderBackend, parentSurface: Surface | null, before?: Surface | null): void;
    private $attachSelf;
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
    $setData(path: string | readonly string[], v: unknown): void;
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
    private $mutationQueued;
    $childrenMutated(): void;
    private $applyChildrenMutated;
    /** This view's own content's extent on a size axis, folded into the
     *  auto-extent max — 0 for a plain view; Image overrides with the bitmap's
     *  natural size. Runs under tracking, so an override may read reactive
     *  state (Image reads `loaded`). */
    protected $contentExtent(size: "width" | "height"): number;
    /** A windowed block's whole logical extent when this view is the scroller
     *  its rows sit in directly (replicate.ts): the rows that exist are only the
     *  window, so `contentHeight` takes the block's extent as its floor — the
     *  same range every renderer's scroll already spans. A change wakes the
     *  child-list cell extentOf already watches, so no other view pays for it. */
    private $virtualHeight;
    /** A DRAGGED VIEW SIZES ITS CONTAINERS FROM WHERE IT WAS PICKED UP. While
     *  the press that drags it lasts, extentOf counts this view at its box at
     *  the press, not where the hand has taken it: a container neither grows
     *  after the drag (a scroller's range would grow ahead of autoscroll, which
     *  would chase it into empty room) nor collapses (a box sized by the very
     *  card being lifted). The drop is the program's: whatever the release
     *  writes is counted from then on. */
    private $pressHome;
    private $dragHome;
    private $freezeHome;
    /** A view joined or left: the hit walk's reach changes with it (interaction.ts). */
    protected $childListChanged(): void;
    /** This view as a developer's report names it: its path from the App and
     *  its class (`app.chart.plot (YearChart)`). */
    $drawingName(): string;
    $setVirtualExtent(h: number | null): void;
    /** Install auto-extent derives for whichever never-set, unowned size slots
     *  qualify — only on views with View children or a native field's text (a
     *  childless view keeps its zero-cost default; Dataset children are not
     *  geometry). Protected so the
     *  App can retarget it from content to its host. */
    protected $bindExtent(): void;
    /** A State or a layout let go of this view's width or height. A size the
     *  author never set is the content's again: the auto-extent that driver
     *  displaced — or never let install, when it applied at boot — takes the
     *  slot, and the parent's auto-extent re-lists its children (it skips a
     *  child whose size a percent or a flex drives, and this one no longer is).
     *  True when the slot has an owner again; else the caller restores a value. */
    $sizeReleased(size: "width" | "height"): boolean;
    private $extentRelistQueued;
    /** THE KERNEL'S AUTO-EXTENT (kernel.md, the layout-pass item): the same
     *  max over the children's footprints as extentOf, evaluated natively over
     *  the table — a container with many children re-derived per frame was half
     *  the calendar's settle on the interpreter. The rule's edges are the
     *  children's geometry cells plus the child-list cell; childrenMutated
     *  re-lists them. Null (the JS derive) when the view measures its own
     *  content (Image) or a child is out of the plane; a child turning 3D
     *  later DECLINES the rule and the JS derive takes over then. */
    private $installKernelExtent;
    /** The kernel auto-extent's word list: the child-list cell, this view's inset
     *  cell on the axis, then each View child's numeric block base (the rule
     *  reads its slots by base). */
    private $extentWords;
    /** THE CONTENT SIZE: what this view holds, with nothing in it giving way.
     *  Its drawn children's extent (below), unless its layout measured the run
     *  and reported it (a run whose children shrink or flex, a flow that wraps),
     *  and then that report, its padding added. A layout that reported the view
     *  has none (its arrangement is chosen by the size it is given) answers the
     *  drawn extent, and a rule that reads it is refused there. */
    private $extentOf;
    /** What this view's drawn children cover, padding included: the content
     *  size when no layout has measured it, and always the page's scroll extent,
     *  which follows what is drawn. */
    $drawnExtentOf(size: "width" | "height"): number;
    /** THIS VIEW'S CONTENT ORIGIN, in its own coordinates: the leading insets of
     *  `padding`. Every child's `x`/`y` is measured from here — laid,
     *  self-placing and `ignoreLayout` alike — which is what makes the content
     *  box a property of the view rather than of whatever arranges it. */
    $contentOrigin(): {
        x: number;
        y: number;
    };
    /** THE ROOM INSIDE: this view's extent on `size` less both of `padding`'s
     *  insets on that axis, never below 0. It is what `100%` and every other
     *  percent resolves against (bind.ts bindPercent), what a layout divides
     *  (`Layout.contentExtent` is this, through the arranged view), and what a
     *  class spanning its parent's content reads (library Divider).
     *  `{ parent.width }` deliberately still answers the parent's literal box —
     *  "the space I am given" versus "the parent's own width". */
    contentBox(size: "width" | "height"): number;
    /** @internal THE ORIGIN SHIFT, at the seam: what this view's own `x`/`y` is
     *  measured from in the coordinates its SURFACE lives in — its position
     *  host's content origin on that axis. The host is the parent, or the
     *  scroller this view travels with (travelWith re-hosts the surface, and the
     *  position slots then mean that scroller's content coordinates).
     *
     *  One number, not a point, and an early literal 0 for the unpadded case:
     *  this runs on every position push, which is every frame of every animated
     *  or laid-out view in the tree. */
    $positionLead(axis: "x" | "y"): number;
    /** The bounding-box extent of this view's visible children on each axis — the
     *  same value auto-extent derives into an *unset* size slot (`extentOf`),
     *  surfaced as read-only reactive attributes (schema.ts marks them readOnly,
     *  so a set is a compile error) so a constraint can CLAMP a size:
     *  `height = { Math.min(classroot.contentHeight, 480) }`. Reading either from
     *  a size constraint is loop-free — `extentOf` excludes percent-bound children
     *  on the derived axis, the same cycle guard auto-extent relies on. Always
     *  live, and independent of this view's own width/height. */
    get contentWidth(): number;
    get contentHeight(): number;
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
    bounds(): {
        x: number;
        y: number;
        width: number;
        height: number;
    };
    /** The POSITION-FREE half of `bounds()`: the transformed box relative to
     *  this view's own untransformed origin — `x`/`y` here are the lead offsets
     *  the transform introduces (0 when untransformed; negative when a
     *  centered-pivot scale-up grows past the origin), `width`/`height` the
     *  footprint extents. Reads ONLY width, height, scale, pivotX, pivotY,
     *  rotation — never `x`/`y` — which is what a layout's place() must consume:
     *  a strategy that read a slot it writes would wake itself and break the
     *  one-pass discipline (pinned by the re-layout test). `bounds()` is this
     *  plus the position, for every reader that is not writing the position. */
    footprint(): {
        x: number;
        y: number;
        width: number;
        height: number;
    };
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
    get childViews(): readonly View[];
    /** Is this view's replicated content virtualized right now? Read-only, and
     *  TRACKED — the policy takes a `{ }`, so a block can engage and disengage
     *  while the program runs, and a constraint reading this follows it.
     *
     *  This is what makes `childViews` legible on a virtualized block: the list
     *  is the instances that exist, which is a subset, and this says so. Counts
     *  of the collection still come from the DATA, which is complete by
     *  definition — but that is now a thing you can see rather than a rule the
     *  runtime enforces by refusing to answer. */
    get virtualized(): boolean;
    /** This view's index in the array its replication presents — 0 for the
     *  first record, following the record as others arrive and leave; -1 on a
     *  view no replication made. A fact: read-only, and a constraint reading it
     *  re-runs when the row's place changes. */
    get rowIndex(): number;
    /** The first and last records of this view's replication any part of which is
     *  in view — the date chip over a chat, "rows 40–58 of 30,500" — as logical
     *  indices, -1 when none is; windowed or not, recycled rows or not. */
    get firstVisibleRow(): number;
    get lastVisibleRow(): number;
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
    get hovered(): boolean;
    /** True while this view holds keyboard focus — a reactive, read-only fact on
     *  every view, set by the focus service (`Focus.focus(v)` moves it). */
    get focused(): boolean;
    /** Focus is on this view or anything inside it. */
    get containsFocus(): boolean;
    get pressed(): boolean;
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
    onScreen: boolean;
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
    visibleRect: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
    /** The composed scale from MY units to DEVICE pixels — ancestor scales ×
     *  devicePixelRatio. THE raster-rung fact: an image pyramid picks its tier
     *  from it, a drawn view its backing density, without reimplementing the
     *  composed transform or reaching for a host global. Within Declare's own
     *  transforms (uniform scale + rotation — a similarity) this is exact and
     *  rotation does not participate; under a non-similar HOST transform (an
     *  embedding page's CSS) it is the largest axis ratio — the rasterization
     *  convention (what CA's contentsScale does). Same at-rest delivery as
     *  visibleRect. Read-only. */
    apparentScale: number;
    /** The default focus-traversal members of this view: its visible View
     *  children in source order (docs/system-design/input.md, Layer 2). The focus
     *  service descends into each; a view whose `tabOrder()` is not overridden
     *  uses this, so an all-default tree is pure tree preorder. An override may
     *  call it to compose ("the rest, minus X"). */
    tabDefault(): View[];
    /** The base body of every view's `onKeyDown`: inside a `focusScope = stop`,
     *  an arrow moves focus to the next member (Right/Down) or the previous one
     *  (Left/Up), Home and End to the first and last. A handler takes the keys it
     *  wants and hands the rest on with `super.onKeyDown(e)`. The behaviour is
     *  the focus service's (keyDefaultHook), so a program with no focus carries
     *  none of it. */
    onKeyDown(e: unknown): void;
    /** Internal focus notification, called by the focus service when this view
     *  gains (true) or loses (false) Declare focus — SEPARATE from the user's
     *  `onFocus`/`onBlur` handlers, so a built-in class (TextInput) can drive
     *  its native element without occupying the author's event slot. No-op on a
     *  plain view. */
    $focusChanged(focused: boolean): void;
    /** The native text element this view is made of, when a NativeText node rides
     *  it (native-text.ts — the library TextInput). Found at attach; null when none. */
    $native: NativeHostLike | null | undefined;
    /** What this view is to assistive technology when it declares no role: a
     *  runtime leaf says (a run of text, a field, a picture, a document) — the
     *  semantic tree asks rather than importing the classes, so a build that
     *  leaves one out never carries it for the tree's sake. Absent on other
     *  views, and everywhere in a build without the layer (each leaf installs
     *  its own under the build flag). */
    $leafRole?: () => "text" | "textField" | "image" | "document";
    /** `centerX`/`centerY` was set: a `center` the kernel was computing from the
     *  box's middle (bind.ts bindAlign's fast path) now asks the view instead. */
    $centerMoved(axis: "x" | "y"): void;
    /** The self-completing exit (Node.discard does the unlink + ex-parent
     *  notify): this override only moves the DEPARTURE hook earlier for the
     *  still-linked caller — presence ends while the tree is WHOLE, so an
     *  `onRetire` reading `parent`, a datapath, or focus sees live state (the
     *  replicator's own order: fire, unlink, teardown). Unlink-first paths
     *  arrive with `parent` null and keep today's timing: teardown's own
     *  lifetime-guarded fire covers them. */
    discard(): void;
    /** Retire this subtree: dispose every standing computation (bindings,
     *  percents, derives, a laid parent's constraints on these slots, the draw
     *  recording), run registered teardowns (a replicator's), uninstall the
     *  arrangement, and destroy the surfaces — so no data or attribute change
     *  can ever wake work for a removed view. Children first; teardown ONLY —
     *  unlinking (and notifying the ex-parent) is discard's, the verb above. */
    $teardown(): void;
    /** Does this view need its real surface even while hidden? A view the
     *  renderer measures or that holds live state in its element says yes. */
    protected $eagerSurface(): boolean;
    /** Is that need only to measure through the surface? Such a view (rich text)
     *  can hold it detached under a waiting ancestor instead of bringing the
     *  ancestor in. A view with live state in its element (media, an editor, an
     *  island) answers no. */
    protected $measuresDetached(): boolean;
    /** Bring this view in if it waits on a stand-in (deferred-surface.ts): the
     *  ONE way a waiting view takes its real surface. "shown" and "settled"
     *  bring it in only when it and every waiting ancestor are shown; the others
     *  are readers that need the surface while it is hidden. The waiting chain
     *  above it comes in first, top down. Returns whether it has a real surface. */
    $ensureReal(why: MaterializeReason): boolean;
    /** Is this view, and every ancestor, shown? */
    private $shownChain;
    /** One waiting view takes its real surface, its parent being real: the
     *  current state flushed in as at attach, in before the next sibling that
     *  has one, then its shown children, then what the stand-in kept. Each step
     *  reads the tree as it is now — nothing here is held across a call. */
    private $comeIn;
    /** A view held detached takes its place, its parent having come in. */
    private $placeDetached;
    /** Push this view's full visual state across the seam. Subclasses extend
     *  it with their capabilities (Text, Image); it runs before the children
     *  attach, so a backend that keeps content in arrival order (the DOM) gets
     *  exactly the paint order the Canvas walk uses: content, then children. */
    protected $flush(s: Surface): void;
    private $flushView;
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
    viewAt(x: number, y: number, except?: View | null): View | null;
    /** Does this view's box contain the root-space point? Geometry only — what
     *  paints ON TOP is `viewAt`'s question — so a drop target can ask about
     *  itself without walking the tree. */
    containsPoint(x: number, y: number): boolean;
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
    rootBounds(): {
        x: number;
        y: number;
        width: number;
        height: number;
    };
    /** @internal the facts' feed (visibility.ts), armed by the attribute
     *  table's onTrack — the first tracked read of a fact — and by a drawing. */
    $armVisibility(): void;
    /** The composed transform from MY frame to ROOT-frame space — `{x, y,
     *  scale, rotation}`, the similarity the language's transforms compose to
     *  (scroll-aware, the hit walk's own math). The METHOD tier's exact answer;
     *  the facts above are its coarse, at-rest companions. */
    rootTransform(): {
        x: number;
        y: number;
        scale: number;
        rotation: number;
    };
    /** The composed similarity from MY frame to `other`'s — `{x, y, scale,
     *  rotation}` — across the islands between our programs: a program hosted
     *  in a window places its menu against the host's layer with it. */
    transformTo(other: View): {
        x: number;
        y: number;
        scale: number;
        rotation: number;
    };
    rootOrigin(): {
        x: number;
        y: number;
    };
    /** The axes this view is placed at the END of its parent on (`y = end`) —
     *  for a view pinned to the page, its surface anchors there (setEndAnchor). */
    $endAnchor: Set<string>;
    /** Does `ignoreScroll` pin this view? Only against its OWN parent's scroll:
     *  a child of a scroller, or of the App (the page). One nested deeper has no
     *  scroll to opt out of — its parent does not scroll — so it scrolls with
     *  its parent, on every backend and in every hit walk alike (the boot check
     *  names it, and where it would pin). */
    $pinsToFrame(): boolean;
    /** The view this one paints in when that is not its parent, else null. */
    private get $travelHost();
    /** The host this view is listed under as a paint guest (planes.md §3.1). */
    $guestOf: View | null;
    /** `paintsIn` changed: move the guest listing, re-host the surface, and let
     *  the declared parent re-arrange and re-measure without it (or with it). */
    $paintHostChanged(): void;
    /** Views painting in this one though declared elsewhere, in entry order. */
    $paintGuests: View[];
    /** Does this view paint somewhere other than its parent? */
    $paintsElsewhere(): boolean;
    /** Does this view never paint at all (an Audio)? A layout does not lay it:
     *  it would take a slot, and a gap, for nothing anyone sees. */
    $paintsNothing(): boolean;
    private $applyTravel;
    /** @internal Re-send x/y through the seam against the CURRENT position host
     *  — the one case where the realized position changes without either slot
     *  moving (a padding write on the host, a travelWith that re-hosts the
     *  surface). */
    $repushPosition(): void;
    /** Scroll this view to the top of its nearest scrolling ancestor — the
     *  imperative companion to the reactive `scrolls`/`scrollY` pair (a click
     *  handler calls it to jump to a target). Both backends do the work in their
     *  Surface; a no-op before attach or with nothing scrolling above. (Named for
     *  the platform primitive — `reveal` is deliberately left free as a member name,
     *  e.g. a `reveal:` fade-in Spring.) */
    scrollIntoView(align?: "start" | "nearest", smooth?: boolean, inset?: number): void;
    /** @internal A request made while the USER is scrolling this scroller waits
     *  until that scroll is over; only the latest one is kept (the scroll verbs
     *  store themselves here, $scrollingChanged runs it). */
    $pendingScroll: (() => void) | null;
    /** @internal The platform reported the user's scroll starting or ending. */
    $scrollingChanged(a: boolean): void;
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
    scrollTo(y: number | {
        x?: number;
        y?: number;
    }, glide?: {
        duration?: number;
        easing?: string;
    }): void;
    /** A request made before this view had a surface, put to it once it has one. */
    private $heldScroll;
    /** Put an offset the model has taken to the surface — or, before the view
     *  has one, hold it for the surface it gets (as scrollTo holds a request):
     *  a correction made while the tree is still building (an end pane over a
     *  virtualized list knows its extent before attach) must not be lost. */
    $putScrollY(y: number): void;
    /** The horizontal twin of `scrollTo` — same request/clamp/hold contract,
     *  for a `scrolls = x` (or `both`) view. */
    scrollToX(x: number, glide?: {
        duration?: number;
        easing?: string;
    }): void;
    /** A RELATIVE request — `scrollBy(dx, dy[, glide])`: the same contract as
     *  `scrollTo`/`scrollToX`, measured from the current facts. The optional
     *  glide is the provider's own motion (see ScrollGlide in backend.ts). */
    scrollBy(dx: number, dy: number, glide?: {
        duration?: number;
        easing?: string;
    }): void;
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
    createView(tag: string, props?: Record<string, unknown>): View;
    raise(below?: View | null): void;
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
    $takesPointer(): boolean;
    private $inputSink;
    /** Re-derive the surface's input wiring — the pusher for attributes that
     *  GRANT interest by their value (`link`; a post-attach handler install goes
     *  through here too). Idempotent: attach-time flush and this call converge
     *  on the same sink/wants pair. */
    $rewireInput(): void;
    /** What the ROUTER needs to know about this view's declared handlers to
     *  arbitrate gestures for it (input.ts HitTarget): whether it answers
     *  double-clicks (so its single click waits out the double window), holds,
     *  or the raw touch family (so the whole multi-finger stream is delivered and
     *  nothing is interpreted). Declaration IS the opt-in — no configuration. */
    private $inputWants;
    /** Stand up the draw method as a tracked, re-recording computation. */
    private $bindDraw;
    /** Hidden — this view or one above it — and no mask's stencil: no one sees
     *  this drawing, so it is not re-recorded (a tracked read of each `visible`
     *  on the way up, so showing it records it). */
    $drawingQuiet(): boolean;
    /** Re-record right now — the explicit half of draw-on-invalidation (the
     *  attribute-driven half is the recording's own tracked reads). Also the
     *  entry point for a draw method assigned after attach. */
    $invalidateDraw(): void;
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
    $applyClip(clip: string | boolean | null): void;
}
/** visibleRect's rest state — one frozen instance, so an off-screen view's
 *  slot never churns (rectEqual gates the writes besides). */
export declare const EMPTY_RECT: {
    x: number;
    y: number;
    width: number;
    height: number;
};
export declare function withCursorDefining<T>(view: Node, fn: () => T): T;
/** The cursor in effect at `node`: the nearest ancestor-or-self datapath
 *  (language §9 — "descendants read fields relative to it"). Each level's
 *  slot is a tracked read, so a cursor appearing, changing, or clearing
 *  ANYWHERE on the chain wakes exactly the reads below it. */
export declare function inheritedCursor(node: Node | null): Cursor | null;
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
export declare function setNativeTextHook(fn: (view: View) => NativeHostLike | null): void;
export declare function setCenterMovedHook(fn: (view: View, axis: "x" | "y") => void): void;
export declare function setFocusDiscardHook(fn: (view: View) => void): void;
/** A view about to be unlinked and discarded (a replicated row whose record
 *  went): focus, if it is inside, notes the place while the view still has
 *  one, so the next Tab starts there and not at the top. */
export declare function focusLeaving(view: View): void;
/** The focus service's default for a key a view's handlers left alone (the
 *  base `onKeyDown`), registered by focus.ts — the same one-way seam. */
/** One class layer's `keyBindings` (key-bindings.md): the attribute as written
 *  and the `classroot` it was written against. A view's layers are kept use
 *  site first, then each class body from the leaf down (instantiate.ts). */
export interface KeyLayer {
    attr: {
        value: unknown;
    };
    croot: View | null;
}
export declare function setKeyDefaultHook(fn: (view: View, e: unknown) => void): void;
export declare function noteFocused(now: View | null, byKeyboard?: boolean): void;
export declare function readContainsFocus(v: View): boolean;
export declare function readFocusedView(app: View): View | null;
/** The focus service hands the focused control's live outline here (focus.ts). */
export declare function noteFocusGeometry(g: {
    readonly root?: unknown;
} | null): void;
export declare function provideGeometryDemand(fn: () => void): void;
export declare function readFocusGeometry(app: View): unknown;
export declare function readTooltipRequest(app: View): unknown;
/** A node's address for an error message: its authored-name path up the tree
 *  (`app.pulse.card`), or its class when anonymous. Cheap, and built only once
 *  a handler has already thrown. */
export declare function nodeLabel(n: Node): string;
export declare function fireEvent(view: Node, event: string, ...args: unknown[]): void;
export declare function viewLayoutReady(): boolean;
/** The person's accessibility preferences, as the host reports them. */
export interface AccessibilitySettings {
    readonly reduceMotion: boolean;
    readonly increaseContrast: boolean;
    readonly reduceTransparency: boolean;
    readonly textScale: number;
}
/** The host's size an App starts from, set by the boot for the build it is
 *  about to run (boot.ts renderProgram, buildProgram's `host`): a program's
 *  first evaluation then reads the window's size, not 0 — so an arrangement, a
 *  fetch or an ad sized by width is right the first time rather than worked out
 *  for a zero-width screen and redone. The runtime's own feed (wireEnvironment)
 *  takes over at mount. */
export { withStartingHost } from "./starting-host.js";
export declare class App extends View {
    /** The view that holds keyboard focus in this program, or null. */
    get focusedView(): View | null;
    /** The focused control's live outline — what a focus ring follows — or null. */
    get focusGeometry(): unknown;
    /** The tooltip a view in this program is asking for now, or null. */
    get tooltipRequest(): unknown;
    constructor();
    /** At build, when the boot knows the host's size: an unset width and height
     *  START at the host's (a runtime write — not a binding, not the program's
     *  own); attach binds them to the host as ever. `own`: what the program sets. */
    $bindStartingExtent(own: ReadonlySet<string>): void;
    /** The app's language travels with its root surface from the start. */
    protected $flush(s: Surface): void;
    /** onReady — the boot transaction's close, DELIVERED (schema.ts App
     *  events): boot is the one settle with no app handler anywhere in it, so
     *  its close cannot be asked for inline (afterSettle) and must arrive as an
     *  event. Registered at attach — the join point of every render path
     *  (mounted, headless, native) — and fired at the close of the FIRST settle
     *  after it: tree standing, constraints wired, geometry computed, nothing
     *  painted, so what the handler writes is in the first frame the user sees.
     *  Once per App instance; an embedded island's App gets its own. */
    private $readyDelivered;
    $attach(backend: RenderBackend, parentSurface: Surface | null, before?: Surface | null): void;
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
    hostWidth: number;
    hostHeight: number;
    scrollY: number;
    pointerX: number;
    pointerY: number;
    pointerHovering: boolean;
    /** True while a pointer (mouse button or touch) is down anywhere in the app —
     *  the press half of the interaction intrinsics (interaction.ts); fed at mount
     *  like the pointer coordinates. Read-only to user code. */
    pointerDown: boolean;
    /** True while the free pointer is over a native text-editing surface (a text
     *  input / textarea / contenteditable — e.g. an editable HTML island). A
     *  custom app cursor reads it to YIELD to the I-beam over a text field:
     *  `cursor: View [ visible = { !classroot.pointerOverText } ]`. */
    pointerOverText: boolean;
    /** The OS color-scheme preference (`prefers-color-scheme: dark`), fed live by
     *  the runtime. Theme an app off it: `fill = { app.systemDark ? 0x0B141B : 0xFFFFFF }`
     *  or drive a `theme` record from it. Read-only to user code. */
    systemDark: boolean;
    /** The person's accessibility preferences, fed live by the host: `reduceMotion`,
     *  `increaseContrast`, `reduceTransparency`, and `textScale` (1 until a host
     *  supplies it). Read below the App as `provided("accessibilitySettings")`. */
    accessibilitySettings: AccessibilitySettings;
    /** Is the page this app lives on visible? The browser's Page Visibility fact
     *  (boot.ts wireVisibility feeds it; the native host feeds the same slot from
     *  its occlusion signal). Ambient motion gates itself on it —
     *  `running = { … && app.pageVisible }` — and because clock membership is
     *  constraint-driven, a `Time` (which pauses itself on this fact) leaving empties the frame loop: a hidden
     *  page books nothing. Read-only to user code; schema.ts has the caveats
     *  (Safari does not report window occlusion). */
    pageVisible: boolean;
    /** Whether the app fills the screen — read it to follow the platform (Esc
     *  leaves full screen), write it to enter or leave. */
    fullScreen: boolean;
    /** Whether the app holds changes it hasn't saved yet: the host asks before the
     *  app goes while it is true (schema.ts). */
    unsavedChanges: boolean;
    /** "Is this device built for touch?" — true when the device's primary pointer
     *  is coarse (`pointer: coarse`): a phone or tablet, keyboard or not. A stable device fact fed
     *  live by the runtime, to size from; a hover reveal keys on `lastPointerType`, and
     *  what follows the pointer on `pointerHovering`. Read-only to user code. */
    touchFirst: boolean;
    /** Does this device HAVE a touch digitizer at all (`any-pointer: coarse`)?
     *  True on a phone, a tablet, AND a touch laptop whose primary pointer is a
     *  trackpad — the case `touchFirst` deliberately answers false. Use it for a
     *  hit-target floor (a finger may still arrive), not to switch layout.
     *  Read-only to user code. */
    hasTouch: boolean;
    /** Does this device have a mouse, trackpad, or stylus at all (`any-pointer:
     *  fine`)? Both this and `hasTouch` can be true. Read-only to user code. */
    hasMouse: boolean;
    /** What the user JUST used: "mouse" | "touch" | "pen", updated live on every
     *  move and press. The honest signal on a hybrid device, where the answer
     *  changes per gesture: reveal hover-only affordances with
     *  `visible = { app.lastPointerType == "mouse" }`. Read-only to user code. */
    lastPointerType: string;
    /** How the app meets the device's own chrome (the notch, the home-indicator
     *  bar): `"safe"` (default) letterboxes the app inside the safe region —
     *  the bars wear the app's fill and every inset reads 0; `"cover"` extends
     *  the box edge-to-edge (viewport-fit=cover, patched at mount) and the
     *  `safeTop`…`safeRight` facts carry the real insets for pinned chrome to
     *  place itself with. A fact about the app, read at mount. */
    edges: "safe" | "cover";
    /** The safe-area insets, in pixels — live (rotation re-reads them), 0
     *  while letterboxed or on any desktop. Under `edges = cover`, pinned
     *  chrome offsets itself: `y = { app.safeTop }`, a bottom bar reserving
     *  `app.safeBottom` below its buttons. Fed by boot.ts wireSafeArea. */
    safeTop: number;
    safeBottom: number;
    underlapBottom: number;
    keyboardHeight: number;
    safeLeft: number;
    safeRight: number;
    /** The shipping page's over-the-wire size in KB (gzipped) and its Declare
     *  source line count — provided by the host/build (see index.ts note), 0
     *  until set. Reactive reads: a stat bound to them settles when they land. */
    $pageWeight: number;
    $sourceLines: number;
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
    demoSources: Record<string, unknown>;
    liveReport: string;
    /** `location` — the app's slice of the URL, the fragment (docs/system-design/location.md). A
     *  two-way reactive string the host seeds from the URL fragment before first
     *  settle, mirrors outward per settle (one history push per changed settle), and
     *  writes back on back/forward. The app owns the grammar: it reads `app.location`
     *  to derive state (`mode = { app.location.split("/")[0] }`) and writes it to
     *  navigate (`app.location = "why"`). The declared initial is the default — the
     *  fragment is omitted at it (§3). Read-write to user code; schema.ts. */
    location: string;
    /** `waypoint` — the STEP: the half of the history coordinate the URL does
     *  not show (the other half of the history entry; `location` is the address
     *  half). The host carries it in the History entry's state object, restores
     *  it on back/forward — a coordinate comes back by traversal, never by
     *  arrival, so a reload starts at the declared initial — and never lets it
     *  near the URL, so it is not shareable and not crawlable, by construction.
     *  The app owns the grammar, same as location. Schema attr; default "". */
    waypoint: string;
    /** app→host navigation channel: `openURL(to)` sets it when no host services
     *  are installed, and a polling host opens the URL and clears it to "". A plain
     *  field, not a reactive attribute — nothing in the tree renders from it, and no
     *  Declare source names it: navigation is the CALL, never an observed attribute.
     *  The FALLBACK half of the verb — a host that registered `hostServices` is
     *  called directly instead, and this field never carries. */
    $pendingNav: string;
    /** The host's service table — the app→host VERBS' direct line, installed at
     *  mount by provideHostServices (boot.ts). Per-app, so two embedded apps on
     *  one page each route to their own host, and a foreign page can supply its
     *  own (route `openURL` into an SPA router). A registered service is called
     *  SYNCHRONOUSLY inside the verb — still within the click's transient user
     *  activation, which is what window.open needs. Null = no host registered:
     *  the verb parks its intent on the matching pending* channel for a polling
     *  host. (The mac bridge replaces the `navigate` service wholesale — Bridge.swift — and
     *  reads neither.) */
    $hostServices: {
        navigate?: (to: string) => void;
        openWindow?: (to: string) => void;
        inspect?: (slot: string) => void;
    } | null;
    /** The host's line for `fullScreen` (boot.ts wireFullScreen): asked to enter
     *  or leave full screen when the attribute is written. Null in a host that
     *  has none — the attribute then only records what was asked. */
    $fullScreenHost: ((on: boolean) => void) | null;
    /** @internal the native host's edited mark, told as `unsavedChanges` changes
     *  (the browser reads the attribute when the page is about to go). */
    $unsavedHost: ((on: boolean) => void) | null;
    /** @internal an EMBEDDED tenant's line to its host island (linkIslandTenant
     *  installs it). Null = not linked (a top-level app, or never linked) —
     *  send() says so instead of vanishing. */
    $hostSink: {
        message(topic: string, payload: unknown): void;
    } | null;
    /** @internal an EMBEDDED tenant's host island (linkIslandTenant installs it):
     *  where this program's tree joins its host's, for focus and the keyboard. */
    $hostIsland: View | null;
    /** @internal A message from this app's host — an island's `post`, or the
     *  embedding page's `tenant.post` — delivered as onHostMessage({ topic, payload }). */
    $receiveHostMessage(topic: string, payload: unknown): void;
    /** postToHost(topic, payload) — the tenant's message VERB, this app → its host
     *  (an island's onPost, or an embedding page's boot({ onPost })). The other half
     *  of the bridge from the facts: consumed once, ordered, never re-readable — for
     *  "do this", not "this is so" (islands design; the state channel is the
     *  `external` attributes). */
    postToHost(topic: string, payload?: unknown): void;
    /** openURL(to) — the navigation SERVICE ACTION (capabilities.md §6): the app
     *  leaves for another address. A link or button calls `app.openURL(url)` in an
     *  activation handler; the compiler reads
     *  the call statically (links.ts → `<a href>` in the static extraction), and at
     *  runtime the host opens `to`. DOM-free: bodies never touch window.location, so
     *  navigation rides this channel like `editing` — one clear way, analyzable. */
    openURL(to: string): void;
    /** The reference schemes a link may carry (location.md §0.4) — the shared
     *  predicate lives at the render seam (backend.ts allowedRef), because the
     *  realization path enforces it too: a disallowed scheme never becomes an
     *  href, so copy-link and middle-click — native paths that never enter
     *  follow — stay shut. */
    static allowedRef(ref: string): boolean;
    /** The destination part of a location — the runtime strips ITS OWN trailing
     *  `@name` (§6's one shared grammar character); the app never writes the
     *  split. `shows` lowers to a comparison against this (instantiate.ts). */
    destinationOf(loc: string): string;
    /** The history verb the NEXT location mirror should use (location.md §0.5.6):
     *  "push" (default), or "replace" — set by follow when the link carries
     *  `replace = true`, and by the host itself on traversal/cold arrivals so a
     *  redirect can never mint an entry (no Back loops). Consumed (reset to
     *  "push") by the host at the mirror. A plain field, like pendingNav. */
    $pendingHistoryVerb: "push" | "replace";
    /** follow(ref) — the ONE operation behind every arrival (location.md §0.5):
     *  a linked view's activation, a rich-text href, a cold URL, back/forward.
     *  Source requests, runtime delivers, destination decides. The app-scoped
     *  hook `onFollowLink(ref) -> ref'` (a user-declared method, §0.6) is applied
     *  ONCE — transform, veto (""), or side-effect; then an external reference
     *  leaves through `openURL`, and a `#…` writes `location`. The anchor
     *  reveal rides the existing retained intent (resolveReveal); an anchorless
     *  arrival seeds the scroll to the top. Re-following the current reference
     *  re-runs the arrival step — no dead clicks. */
    followLink(ref: string, replace?: boolean): void;
    /** The destination gating an anchored view: walk the tree for `anchor ===
     *  name`, then up from it for the nearest `shows`. null = no such anchor
     *  (the name is a destination or a computed location); "" = an anchor
     *  outside any destination (reveal within the current location). */
    private $destinationOfAnchor;
    /** app→host channel for openWindow, exactly like pendingNav: the verb writes
     *  it, the host polls it on the next frame and window.opens (still inside the
     *  click's transient user activation, so it isn't popup-blocked). */
    $pendingOpen: string;
    /** app→host channel for the Inspector (the third of the same shape). A button
     *  calls `app.inspect("run:spring")` naming an island slot — or `""` for this
     *  app itself — and the host opens the Inspector on that subject. A plain
     *  field, not a reactive attribute: nothing renders from it, and no Declare
     *  source reads it. */
    $pendingInspect: string | null;
    /** inspect(slot) — the Inspector SERVICE ACTION. `slot` names an embedded
     *  app's island ("run:spring"); omit it to inspect this app. Like openURL(),
     *  the intent rides the service table (or its channel fallback), so a `{ }`
     *  body never touches the document. */
    inspect(slot?: string): void;
    /** openWindow(to) — openURL's NEW-WINDOW sibling (a "View Source" that must
     *  not replace the running app). Same discipline: bodies never touch
     *  `window`, the intent rides the service table (or its channel fallback).
     *  A registered service runs synchronously inside the activation, which is
     *  MORE popup-safe than the old next-frame poll, not less. */
    openWindow(to: string): void;
    /** The reveal intent held from `location`'s trailing `@name` (location.md §6) —
     *  null when the location carries no anchor. Retained across settles until the
     *  name appears in a settled tree; re-armed or cancelled when `location` changes. */
    private $pendingAnchor;
    private $lastRevealLocation;
    /** Resolve the pending `@name` reveal against the current settled tree. The host
     *  calls this after settles — and each frame while an intent is held, so a cold
     *  deep link (`/#guide/22-reach@some-heading`) fires once the DataSource lands and
     *  the heading renders. A location CHANGE re-arms the intent from its trailing
     *  `@name` (a change with no anchor cancels it); a resolved name fires the reveal
     *  and clears the intent. Runtime-side and backend-agnostic — the reveal itself
     *  splits at the surface seam (DOM scrollIntoView / canvas scroll clamp). Returns
     *  the name it revealed this call (else null) — the host ignores it; tests read it. */
    $resolveReveal(): string | null;
    /** Is an `onArrive` handler declared? (Installed by instantiate like every
     *  language member; a TS subclass may simply define one.) Its presence is
     *  the policy switch: declared, the app owns the landing. */
    private $hasArrive;
    /** The view an anchorless location lands on: the destination view (`shows`
     *  === the location's destination), or the App itself when no view declares
     *  it (a computed-location family, or the bare ""). Resolved at dispatch
     *  time, off the settled tree. */
    private $destinationView;
    /** @internal the values the host provides, by name (`hostProvided` reads).
     *  Seeded from build's `provides` when there are any, so the app's very
     *  first evaluation — at instantiate, before any settle or link — reads them.
     *  Null in a build without host values (boundary.ts): no read could reach them. */
    readonly $hostValues: BoundaryValues | null;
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
    hostProvided(name: string, fallback?: unknown): unknown;
    $provideHostValue(name: string, value: unknown): void;
    /** The value this app exposes under `name` — one of its `exposes` names — or
     *  undefined when it exposes no such name. Behind the page's read (the tenant
     *  handle's `exposed`; an island reads through its own); tracked, so an
     *  `observe` over it follows. */
    $exposed(name: string): unknown;
    /** The DEFAULT landing, exposed — what the platform does with an arrival
     *  when no `onArrive` is declared: scroll the target into view, honoring
     *  `revealInset` (the App itself starts at its top). A document app that
     *  declares `onArrive` for the extra work composes the scroll back by
     *  calling this — the same move as `tabOrder()` composing `tabDefault()`. */
    reveal(target: View): void;
    /** Re-arm the reveal intent for the CURRENT location — follow's no-dead-click
     *  rule (§0.5): re-following `#why@story` while already there re-runs the
     *  reveal, which resolveReveal's location-change guard would otherwise skip. */
    $rearmReveal(): void;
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
    private $pumpOn;
    private readonly $revealPump;
    /** Stop the pump when the app leaves — a held intent must not keep the
     *  frame loop alive past the app (registered once, at first arm). */
    private $pumpRetireHooked;
    private $hookPumpRetire;
    /** Enroll the pump at the close of the current settle when the location
     *  carries an `@name`. Armed from `location`'s own push (the write IS the
     *  event), from rearmReveal, and once at mount for the cold-arrival seed.
     *  Arms, never resolves: resolution belongs to the pump's frame ticks — and
     *  to any host or test that calls resolveReveal itself (the pinned
     *  first-call contract). A no-anchor location makes this a peek and a no-op. */
    $scheduleReveal(): void;
    /** Cancel a HELD reveal intent — the user's first scroll or touch takes
     *  ownership of the viewport (location.md §0.5.5, the uncontrolled-editor
     *  rule): a reference SEEDS the scroll position, it never owns it. The host
     *  calls this from its scroll/wheel/touch listeners; a reveal that already
     *  landed cleared the intent itself, so this is a no-op then — which is what
     *  makes the reveal's own scrollIntoView (whose scroll event arrives a tick
     *  later) safe from self-cancellation. */
    $cancelReveal(): void;
    /** The host's departure hook (scroll-places.ts): called at the first
     *  `location` or `waypoint` write of a settle — the moment the app leaves
     *  where it was, before anything later in that handler moves the page — so
     *  the host can note where the user was. Null on a host that keeps no
     *  history. */
    $onDepart: (() => void) | null;
    private $departArmed;
    $departing(): void;
    /** Linking knobs (location.md §0): `revealInset` — pixels of fixed chrome a
     *  reveal must clear (the scroll-margin analogue); `crawlSeeds` — extra
     *  references the extraction crawl seeds beyond the registry. */
    revealInset: number;
    crawlSeeds: unknown[];
    /** The app's human name — hosts surface it where names go: the page title
     *  (host-client mirrors it per settle, before the location history push so
     *  back/forward entries carry the state's name) and the crawled document's
     *  <title> (the extractor reads the settled value). Author-settable, literal
     *  or constraint; "" (the default) leaves the host's served title alone. */
    appName: string;
    language: string;
    /** The App's auto-extent is the HOST, not its content: an unset width/height
     *  follows hostWidth/hostHeight (reactive on resize), so the root app fills its
     *  enclosing area with no declaration — the near-universal case. An explicit
     *  `width = …` still wins (isSet skips the derive), and there is no children
     *  guard: the app fills its host even while empty. This is the exact yielding
     *  default the content path uses (View.bindExtent), retargeted from content to
     *  host — so a resize repaints like any dependency. `minWidth`/`minHeight`
     *  floor the derive (tracked reads, so a reactive floor re-applies live). */
    protected $bindExtent(): void;
    /** An App is CLIPPED BY DEFINITION (ruled 2026-07-29): a program owns its
     *  rectangle. The boolean form of `clip` is absorbed here — the per-axis
     *  realization (overflow along a declared scroll axis is the page's range;
     *  overflow along any other axis is out of frame) lives in the backend's
     *  root scroll styling, composed with `scrolls`. A path clip keeps its
     *  paint+hit meaning; `clip = false` is refused at compile time (check.ts). */
    $applyClip(clip: string | boolean | null): void;
    /** Derive "can the page scroll right now?" from the model — a declared
     *  scroll axis with overflowing content, or a frame the floors hold larger
     *  than the host — and hand it to the root surface (backend.ts
     *  setPageScrollable), which keys the app's gesture default on it: pan
     *  stays with the user exactly when the page has somewhere to go, and
     *  retires (stilling the rubber-band) when it doesn't. Reactive — content
     *  growth, floor changes, and host resizes all re-derive; child mutations
     *  re-run it through childrenMutated like the auto-extent derives. */
    private $pageScroll;
    private $bindPageScroll;
    $childrenMutated(): void;
}
