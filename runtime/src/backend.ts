// The render seam — the single boundary between the view model and whatever
// draws it. This is Declare's answer to LZX's view→"sprite" contract, kept but
// cleaned of Flash-era baggage (no frames/play, rotation/scale, capability
// probing, or Flash a11y attributes).
//
// Two implementations sit behind it: the DOM backend (dom-backend.ts, R0) and
// the Canvas backend (R1). A View talks only to a Surface and never learns
// which one it has; the runtime injects the backend, so the application never
// names a substrate (APPROACH §4) — the property that lets a later optimizing
// runtime choose a backend per view / per hierarchy.

import type { Backdrop, BoxStroke, Color, Fill, Filter, Gradient, Inset, Radius, Shadow, Stroke } from "./value.js";
import type { Affine } from "./affine.js";
import type { TextStyle, FontWeight } from "./measure.js";
import type { DisplayList } from "./draw.js";

/** The reference schemes a link may carry (location.md §0.4): the app's own
 *  fragment, the web's, mail, a phone's (a call, a message), or a relative path — never javascript:/data:.
 *  Shared by BOTH enforcement points: App.followLink (the operation), and the
 *  realization seam (a disallowed scheme never becomes an href, so the native
 *  paths that bypass follow — copy-link, middle-click — stay shut too). */
export function allowedRef(ref: string): boolean {
  if (ref.startsWith("#")) return true;
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(ref);
  if (m === null) return true; // relative path
  const scheme = m[1].toLowerCase();
  return scheme === "http" || scheme === "https" || scheme === "mailto" || scheme === "tel" || scheme === "sms";
}
/** Is `ref` one a link may not carry? Said once each: the link goes nowhere, and nothing else would say so. */
const REFUSED = new Set<string>();
export function refusedRef(ref: string): boolean {
  if (allowedRef(ref)) return false;
  const scheme = ref.slice(0, ref.indexOf(":") + 1);
  if (!REFUSED.has(scheme)) { REFUSED.add(scheme); console.error(`[Declare] a link may not carry ${scheme} — it goes nowhere. It takes http:, https:, mailto:, tel:, sms:, a path, or #a place in the program`); }
  return true;
}

/** One styled run of rich text (or a hard line break). Fully RESOLVED — the
 *  RichText class bakes the effective font/color into each run so a backend
 *  just realizes what it is told (no palette knowledge across the seam). */
export type RichRun =
  | { text: string; size: number; weight: FontWeight; italic: boolean; family: string; strike: boolean; color: number; tracking: number; fill?: Fill; href?: string; underline?: boolean; shadow?: Shadow; outline?: Stroke; transform?: "uppercase" | "lowercase" | "capitalize" | "capitalizeWords"; smallCaps?: boolean }
  // An inline image (CommonMark `![alt](src)`) — an atomic replaced box in the
  // flow. `src` is the (asset-resolved) URL; `alt` shows if it cannot load and
  // is the mac fallback; `href` wraps it in a link when the image is itself a
  // link's content. Natural size caps to the flow width.
  | { img: { src: string; alt: string; title?: string; href?: string } }
  // An INLINE VIEW's SLOT — a real view of a program class, placed in the
  // flowing text as an atomic box (rich text's inline views). Only the slot's
  // IDENTITY and its current SIZE cross the seam: the view itself is an
  // ordinary positioned Declare view, and the renderer's only job is to reserve
  // this much room in the line and say where the room landed (`onSlots`).
  // `baseline` is the view's OWN first baseline, measured down from the top of
  // its box — what the line sits it by, so a chip's label lines up with the
  // words around it (an inline-block's CSS baseline, and the same number the
  // manual flow uses). Absent when nothing in the view's subtree claims one:
  // then its BOTTOM sits on the line's baseline, the placement a replaced box
  // (an `<img>`) gets.
  | { view: { slot: string; width: number; height: number; baseline?: number } }
  | { br: true };

/** One inline-view slot's measured box inside its flow — the GEOMETRY FACT the
 *  renderer publishes and the inline-view Layout places from. One shape on
 *  every renderer: the DOM reads back the placeholders it emitted, the manual
 *  flow computes the boxes as it wraps the line. Flow-local coordinates. */
export interface SlotBox { x: number; y: number; width: number; height: number }
/** One block of a rich-text flow — a paragraph or heading (`tag` = "p" | "h1"…
 *  "h6" for native semantics), its inline runs, the space above it, and its line
 *  leading. A flow is an ordered list of these; the browser (DOM) or the manual
 *  layout (Canvas) flows the runs and stacks the blocks. `align` shifts each
 *  finished line (a table cell's GFM column alignment); absent/`"left"` is the
 *  default, so a plain paragraph carries nothing. */
export interface RichBlock { tag: string; runs: RichRun[]; gapBefore: number; lineHeight: number; fontSize: number; family?: string; weight?: FontWeight; align?: "left" | "center" | "right"; pre?: boolean; anchor?: string }

/** Where a top-level node sits in its flow's width — the `richTextLayout`
 *  geometry: `ml`/`mr` inset the track, `maxWidth` (0 = none) caps the box
 *  inside it, and `align` places a capped box in the track. */
export interface RichBox { ml: number; mr: number; maxWidth: number; align: "left" | "center" | "right" }

/** A STRUCTURAL node of a document flow — for a backend whose native flow lays
 *  a whole document out (`richBlocks`). Every number is resolved model-side and
 *  is the one the view path lays the same structure out by, so the two agree:
 *  - `list`: each item's marker (one right-aligned block in a `markerBox`-wide
 *    column at the item's left) beside its blocks, indented `indent`; items
 *    `itemGap` apart. A `loose` list's items hold paragraphs (CommonMark).
 *  - `quote`: its blocks indented `indent` past a `ruleWidth` rule spanning them.
 *  - `rule`: a 1px line.
 *  - `code`: a `pre` block in a rounded box, padded, with an optional left bar;
 *    its lines scroll horizontally, and the bottom padding scrolls with them,
 *    so an overlay scrollbar sits on the padding and never on a line.
 *  - `table`: even columns `gap` apart, rows `rowGap` apart, a rule under the
 *    header row.
 *  `gapBefore` is the space above the node; `box` is set on top-level nodes. */
export type RichNode =
  | (RichBlock & { box?: RichBox })
  | { tag: "list"; gapBefore: number; box?: RichBox; loose: boolean; indent: number; markerBox: number; itemGap: number; items: { marker: RichBlock; blocks: RichNode[] }[] }
  | { tag: "quote"; gapBefore: number; box?: RichBox; indent: number; ruleWidth: number; ruleColor: number; blocks: RichNode[] }
  | { tag: "rule"; gapBefore: number; box?: RichBox; color: number }
  | { tag: "code"; gapBefore: number; box?: RichBox; fill: number | null; radius: number; pad: number; padLeft: number; bar: { width: number; color: number } | null; block: RichBlock }
  | { tag: "table"; gapBefore: number; box?: RichBox; gap: number; rowGap: number; ruleColor: number; header: RichBlock[]; rows: RichBlock[][] };
export type RichStructure = Exclude<RichNode, RichBlock & { box?: RichBox }>;

/** True for a node that holds other nodes or boxes — not a run-bearing block. */
export function isStructural(n: RichNode): n is RichStructure {
  return n.tag === "list" || n.tag === "quote" || n.tag === "rule" || n.tag === "code" || n.tag === "table";
}

/** The optional GLIDE on a scroll request (`scrollTo(y, glide)` and kin): a
 *  hint the scroll PROVIDER executes in its own loop — the browser's smooth
 *  scroll, an NSAnimationContext, the runtime provider's tween. Explicitly
 *  platform motion, not a Declare Animator: the provider's curve, no Animator
 *  semantics, cancelled by a gesture in flight. `easing` names a Declare
 *  easing curve where the provider can honor one (mac, runtime); the DOM
 *  uses its own. Absent = an immediate request. */
export interface ScrollGlide { duration?: number; easing?: string }

/** The stencil half of a mask: a live view — its surface (null until it
 *  attaches) and its box, read at paint time. `x`/`y` are the stencil's own
 *  slots, which are CONTENT coordinates in the masked view (View.padding), so
 *  a reader placing the bitmap adds `$positionLead` exactly as the seam does
 *  for the stencil's own surface. */
export interface MaskStencil {
  /** the stencil view's handle: a renderer that keeps drawings by handle reads its drawing by it */
  readonly stencilHandle: number;
  readonly $surface: Surface | null;
  readonly x: number; readonly y: number; readonly width: number; readonly height: number;
  $positionLead(axis: "x" | "y"): number;
}
export type MaskSpec = { readonly kind: "gradient"; readonly gradient: Gradient } | { readonly kind: "view"; readonly stencil: MaskStencil };

/** What can cross the bitmap seam: a decoded still, or a video element whose
 *  current frame is the picture. Both answer `drawImage`; both place as an
 *  absolutely-positioned child on the DOM. */
export type Bitmap = HTMLImageElement | HTMLVideoElement;

/** How an Image or Video scales its bitmap into the view box — its `fit`, the
 *  ImageFit vocabulary. */
export type Stretch = "none" | "width" | "height" | "both" | "cover" | "contain";

/** The pointer events a view can answer at R5 (`onPointerDown` / `onPointerUp` /
 *  `onClick`). A click is not a platform event here — the shared router
 *  (input.ts) synthesizes it as "press and release resolved to the same
 *  view", so both backends decide it identically by construction. */
export type PointerType = "pointerDown" | "pointerUp" | "click" | "doubleClick" | "pointerMove" | "pointerOver" | "pointerOut"
  | "dragStart" | "drag" | "dragEnd"           // the RESOLVED drag: a press that wandered (docs/system-design/drag.md)
  | "hold"                                     // a press held in place — the tap-hold / click-hold fact
  | "contextMenu"                              // the platform's context gesture (right-click / two-finger tap); touch context rides onHold
  | "touchStart" | "touchMove" | "touchEnd" | "touchCancel"    // RAW multi-finger, for an app owning its own gestures
  | "pinchStart" | "pinch" | "pinchEnd"        // the RECOGNIZED two-finger gesture (compositing.md §II.2) — cumulative e.scale, root-space e.center
  | "wheel";                                   // the wheel stream over this view (trackpad pinch included)
export const POINTER_TYPES: readonly PointerType[] = ["pointerDown", "pointerUp", "click", "doubleClick", "pointerMove", "dragStart", "drag", "dragEnd", "pointerOver", "pointerOut", "hold", "contextMenu", "touchStart", "touchMove", "touchEnd", "touchCancel", "pinchStart", "pinch", "pinchEnd", "wheel"];

/** The raw-touch member of the family: declaring one of these is a view's
 *  statement that it owns multi-finger gestures in its subtree (the backend
 *  then stops the browser from claiming them — dom-backend setGestureOwner). */
export const TOUCH_TYPES: readonly PointerType[] = ["touchStart", "touchMove", "touchEnd", "touchCancel"];

/** The recognized two-finger family (compositing.md §II.2): declaring any of
 *  these IS the claim of the two-finger gesture over that subtree — realized
 *  as `touch-action: pan-x pan-y` (single-finger pan stays the page's; only
 *  pinch retires — the same narrowing `claim = x` performs for drags). */
export const PINCH_TYPES: readonly PointerType[] = ["pinchStart", "pinch", "pinchEnd"];

/** A view's input route across the seam — one call per delivered event,
 *  with the point in the receiving view's own coordinates. Having a sink is
 *  also the surface's *hit-test presence* (see Surface.setInput): route and
 *  flag are deliberately one thing, so they cannot disagree. */
export type InputSink = (type: PointerType, x: number, y: number, extra?: Record<string, unknown>) => void;

/** What a view's DECLARED handlers tell the router — and the backend — about
 *  arbitrating its gestures (view.ts inputWants → input.ts HitTarget). Travels
 *  with the sink because it is the same fact: a sink exists because handlers do.
 *
 *  `wantsDrag`/`wantsTouch`/`wantsWheel` are also the backend's GESTURE CLAIMS
 *  (the language rule: declaring a handler claims from the browser exactly what
 *  that handler needs to fire, nothing more). The DOM backend realizes a claim
 *  as the element's `touch-action` (setInput); the canvas backend arbitrates
 *  per gesture at its shared element. A claim covers the declaring view's
 *  subtree and runs one way — measured on Chrome and iOS Safari (2026-07-27),
 *  a descendant cannot hand a claimed pinch back to the browser. */
export interface InputWants {
  wantsDoubleClick: boolean;
  wantsHold: boolean;
  wantsTouch: boolean;
  /** Declares a drag event (`onDragStart`, `onDrag`, `onDragEnd`) — claims the
   *  single-finger drag over this view (a finger that lands here drags instead
   *  of panning); pinch stays the user's. A mouse drag was never the browser's,
   *  so desktop is unchanged (docs/system-design/drag.md R1). */
  wantsDrag: boolean;
  /** Declares `onPointerMove` — every move, hover included, goes to the nearest
   *  view up the hit chain that declares it (R7). Claims nothing. */
  wantsMove: boolean;
  /** Takes clicks: declares `onClick`, `onDoubleClick` or `onHold`, or has a `link`
   *  — a press on it is a click candidate until it wanders, so a drag over it
   *  starts only past the threshold (R2). */
  takesClicks: boolean;
  /** The AXIS the drag claim covers (`claim = x | y | both`, D8 RULED
   *  2026-07-30 — claim-surface.md): `both` is today's whole-gesture claim;
   *  `x`/`y` scope it, leaving the CROSS axis to the enclosing regime (a
   *  column drag owns horizontal while the page keeps vertical pan).
   *  Meaningful only with wantsDrag. */
  claimAxis: "both" | "x" | "y";
  /** Declares `onContextMenu` — the platform's context gesture over this
   *  view (right-click, two-finger tap). The router suppresses the browser's
   *  own menu exactly where the handler is declared, nowhere else. */
  wantsContext: boolean;
  /** Declares the onPinch family — claims the TWO-FINGER gesture over this
   *  view's subtree (`touch-action: pan-x pan-y`: single-finger pan stays
   *  the enclosing regime's; only the browser's pinch retires). The router
   *  recognizes two fingers and delivers pinchStart/pinch/pinchEnd with
   *  cumulative `scale` and the root-space `center`. */
  wantsPinch: boolean;
  /** Declares the onPinch family and takes a TRACKPAD's pinch too (`pinchDevices`
   *  is not `touch`): its wheel-with-ctrl stream, and Safari's gesture events,
   *  arrive as the same pinchStart/pinch/pinchEnd (trackpad-pinch.ts). */
  wantsTrackpadPinch?: boolean;
  /** Declares `onWheel` — claims the wheel stream over this view, trackpad
   *  pinch included (it arrives as wheel deltas). ⌘+/− dispatches no event
   *  and stays out of everyone's reach. */
  wantsWheel: boolean;
}

/** A native editable text field over a surface's box (input.md, Layer 3). The
 *  backend owns the native element (`<input>`/`<textarea>`) — its creation,
 *  geometry sync, and DOM focus — and reports the user's edits and focus
 *  changes back through these callbacks; the TextInput class owns the model
 *  `text`. Both backends realize it as real DOM (the DOM surface hosts it
 *  in-box; the Canvas backend overlays it on the shared canvas at the surface's
 *  screen box) — native caret, selection, IME, and a11y for free (the ruled
 *  D-5 approach). */
export interface EditableSpec {
  value: string;
  multiline: boolean;
  /** Native spellcheck/red-squiggle underlines — off for a code field. */
  spellcheck: boolean;
  /** What the field holds (TextInput.purpose, purpose.ts): the autofill name,
   *  keyboard and capitalization the platform is told. */
  purpose: string;
  /** What is typed is hidden, as a password is. */
  concealed: boolean;
  /** The caret and the selection's highlight are shown (TextInput.showsCaret). */
  caret?: boolean;
  /** Soft-wrap long lines (true) vs. keep them on one line and scroll
   *  horizontally (false) — a code field wants no-wrap + h-scroll. */
  wrap: boolean;
  /** Where the text sits inside the field — the field's `padding`, an Inset
   *  (one number for all four sides, or [top, right, bottom, left]). 0 = flush
   *  (the default); a code field wants breathing room off the box edge. */
  padding: Inset;
  placeholder: string;
  /** What the placeholder is drawn in (TextInput gives the theme's `textInputPlaceholderColor`); null, the browser's gray. */
  placeholderColor?: number | null;
  style: TextStyle;
  /** Asked about a change BEFORE it lands, with the text it would produce: the text
   *  to show (the same to let it land; another to apply instead, as one undoable
   *  step), or null to refuse it. Absent: every change lands. A change the
   *  platform can't describe beforehand (a composition, autofill, undo) lands and
   *  is reported unchecked instead (editable-input.ts). */
  admit?: (next: string) => string | null;
  /** A change has landed: the element's value, and whether `admit` already saw it
   *  (false: a composition, autofill, undo — the model judges it now). */
  onInput: (value: string, checked?: boolean) => void;
  /** The native element gained / lost DOM focus (a click in, or focus moving
   *  away) — for syncing Declare focus with the platform. */
  onFocus: () => void;
  onBlur: () => void;
  /** Enter pressed on a single-line field (submit) — or on a multi-line one
   *  with `enterSubmits`, where Shift-Enter types the line break instead. */
  onEnter?: () => void;
  /** A multi-line field whose Return submits (`TextInput.enterSubmits`). */
  enterSubmits?: boolean;
  /** What an on-screen keyboard's Return key says: "next", "go", or "" for
   *  the platform's own (a field in a Form: Form.enterMoves). */
  enterHint?: string;
  /** The field takes no focus and no edits (`TextInput.disabled`). */
  disabled?: boolean;
  /** The native selection moved — the caret is a zero-length range. */
  onSelect?: (start: number, end: number) => void;
}

/** One view's handle on the rendering substrate — the Declare "sprite".
 *
 *  Setters are fine-grained (one platform mutation each, not a batched
 *  setBounds) so that when reactivity arrives (R4) a constraint on a single
 *  attribute updates exactly that, in proportion to what changed.
 *
 *  R0 covers geometry + background + visibility; R3 adds the visual-leaf and
 *  drawing capabilities (clip, drawing, text, image). Each is one capability,
 *  substrate-neutral, and pay-per-use: a view that never draws, says nothing,
 *  and shows no image only ever exercises the R0 seven. */
export interface Surface {
  setX(v: number): void;
  setY(v: number): void;
  setWidth(v: number): void;
  setHeight(v: number): void;

  /** The box paint: a solid Color (null = nothing) or a
   *  Gradient, plus the box's decoration — corner rounding (paint-only, the
   *  ruled lean), an INSIDE border, and a drop shadow cast by the border box
   *  (CSS semantics: never painted under the box). Each backend realizes
   *  them with its own paint primitives — the Canvas walk branches its box
   *  paint, the DOM brushes CSS properties (the ruled firewall precision:
   *  CSS as paint primitive, never as styling model) — pinned identical by
   *  the cross-backend suite. */
  setFill(fill: Fill): void;
  setCornerRadius(r: Radius): void;
  setStroke(stroke: BoxStroke): void;
  setShadow(shadow: Shadow | null): void;

  setVisible(visible: boolean): void;
  setOpacity(opacity: number): void;

  /** The pointer cursor shown while the pointer is over this surface (a CSS
   *  cursor keyword; "" = inherit). The DOM brushes style.cursor on the
   *  view's element; the canvas resolves it on the hover walk and brushes
   *  the host element. Applies to views that take input (a sink is the hit
   *  target on both backends). */
  setCursor(cursor: string): void;
  /** "none" = this element and its subtree are transparent to the pointer;
   *  "" / "auto" = normal. Overlay chrome (the Inspector) relies on it. */
  setPointerEvents(mode: string): void;
  /** The base direction of this view's text and fields, inherited by what it
   *  holds: "ltr", "rtl", "auto" (from the first strong letter), "inherit". */
  setDirection?(d: string): void;
  /** A view pinned to the page's frame and placed at its END on an axis
   *  (`y = end` on an ignoreScroll child of the App): the browser holds it
   *  against the window's edge itself, through its chrome moving and the
   *  overscroll bounce, rather than following a position written in script. */
  setEndAnchor?(axis: "x" | "y", on: boolean): void;

  /** Uniform scale about a pivot in the view's own coordinates (paint-only,
   *  never layout). scale 1 = identity; the DOM brushes a CSS transform, the
   *  Canvas walk applies ctx.scale about the pivot (and its inverse on the hit
   *  walk, so a scaled view stays clickable). */
  setScale(scale: number, pivotX: number, pivotY: number): void;

  /** Rotation in degrees, clockwise, about the SAME pivot setScale uses
   *  (paint-only, never layout; scale-then-rotate is the documented order —
   *  they commute for uniform scale). The runtime always pushes setScale
   *  alongside this call, so a backend may keep one composed transform.
   *  Optional — a backend adopts independently; the seam table says which. */
  setRotation?(deg: number, pivotX: number, pivotY: number): void;
  /** The whole paint transform as ONE affine matrix, local → parent before
   *  the view's own x/y (graphics-pass.md §5: per-axis scale and skew joined
   *  scale and rotation; runtime/src/affine.ts builds it about the pivot).
   *  A backend that implements this never sees setScale/setRotation; one
   *  that omits it still gets the similarity pair. */
  setTransform?(m: Affine, pivotX: number, pivotY: number): void;
  /** The third dimension (graphics-pass.md §6): rotations about X/Y and a Z
   *  push about the same pivot, projected through the parent's perspective
   *  (carried here so a backend need not walk up). null = in its plane. DOM
   *  `rotateX()/rotateY()/translateZ()` + `backface-visibility`; canvas a
   *  group layer drawn through the homography in strips; Mac a CATransform3D
   *  with the parent's `sublayerTransform` perspective. */
  setTransform3D?(spec: { rotateX: number; rotateY: number; translateZ: number; backfaceHidden: boolean; perspective: number; originX: number; originY: number } | null): void;
  /** This view is the EYE for its children's 3D (CSS `perspective`, px; 0 = none). */
  setPerspective?(px: number): void;

  /** The compositing OPERATOR this surface lands with against what has
   *  already painted beneath it within the nearest isolating ancestor
   *  (compositing.md §4.1 — the App root, a group-opacity subtree, a
   *  scroller's content group, an island boundary; plain containers are
   *  transparent to blending). The token is the schema's camelCase BlendMode
   *  enum ("multiply", "colorDodge", …; "normal" = plain painting); each
   *  backend maps it to its native operator — CSS mix-blend-mode, canvas
   *  globalCompositeOperation, Core Animation compositingFilter. A blending
   *  surface blends as a UNIT, children included (its subtree composites
   *  internally first, then the finished group lands with the operator).
   *  Paint only, never input. Optional — a backend that composites nothing
   *  (headless) omits it, with its seam-table row saying so. */
  setBlend?(mode: string): void;

  /** How this surface's subtree resamples its images and drawings when
   *  shown at another size: "smooth" (the platform's blending, as before) or
   *  "pixelated" — every pixel a solid block, a drawing held at one pixel per
   *  view unit, so pixel art stays sharp under any scale above it. Inherited
   *  by the whole subtree, as a transform is: a backend resolves it from the
   *  nearest ancestor that set it. Paint only, never input. Optional — a
   *  backend that paints nothing (headless) omits it. */
  setScaling?(mode: string): void;

  /** The frost (compositing.md §3.2): sample everything already painted
   *  beneath this surface's own painted shape at the moment it paints,
   *  blur by `blur` px (over-scanning the sample by the same radius so
   *  edges do not bleed dry), multiply saturation by `saturate`, and land
   *  the result clipped to the shape — the surface's own fill then paints
   *  over it, which is how every platform's material works. null = none.
   *  DOM: `backdrop-filter`, compositor-native. Canvas: the sample-under
   *  technique at composite time. Optional — a backend that composites
   *  nothing omits it; the seam table says which. */
  setBackdrop?(spec: Backdrop | null): void;
  /** The view's own painted subtree filtered as a group (graphics-pass.md
   *  §1): DOM `filter:` on the element; canvas an offscreen group landed
   *  through `ctx.filter` (shadow/tint natively); Mac `layer.filters` (+ the
   *  layer's own shadow). Lengths are view units. null = none. */
  setFilter?(list: readonly Filter[] | null): void;
  /** A soft alpha mask over the view's painted (clipped) subtree (graphics-
   *  pass.md §2): a gradient's alpha over the box, or a STENCIL — another view
   *  whose surface the backend reads lazily (it may attach after this push)
   *  and whose x/y/width/height place it inside the masked box. DOM
   *  `mask-image`; canvas a `destination-in` pass over the group layer; Mac
   *  `layer.mask`. null = none. */
  setMask?(spec: MaskSpec | null): void;

  /** Clip this surface's subtree to a shape (SVG path data, view-local
   *  coordinates); null = unclipped. Applied at composite time — moving or
   *  re-clipping never re-rasterizes content (rendering model rule 3). */
  setClip(pathData: string | null): void;

  /** The BOX-clip (`clip = true`): clip the subtree to this surface's OWN box
   *  (rounded by cornerRadius), tracking the box as it animates — no re-derive.
   *  Semantically CONTAINMENT, not just paint: on the DOM backend this is
   *  `overflow: clip`, so children positioned outside the box also contribute
   *  no scrollable overflow to the document and cannot be focus-scrolled into
   *  view — matching the canvas backend, whose frame physically cannot reveal
   *  or scroll to off-box content. (A shape clip, by contrast, is paint+hit
   *  only.) This is what lets an app park a panel beyond a clipped container
   *  — or declare `clip = true` on the App itself to pin every interaction
   *  in-window — without the browser growing a scroll extent. */
  setBoxClip(on: boolean): void;
  /** This surface's CONTENT INSET (`View.padding`) — and the only part of the
   *  content box the seam is told about. The origin shift is already in the
   *  children's own `setX`/`setY` (view.ts positionLead), so paint, hit and
   *  the compositor walks need nothing; what they cannot derive is the
   *  TRAILING inset, which is real room only a scroller can show. A padded
   *  scroller must stop the full bottom (and right) inset after its last
   *  child rather than flush against it — the thing CSS got wrong for a
   *  decade — so each backend folds this into its own scroll-extent answer.
   *  Optional: a backend that realizes no scrolling has nothing to do with it. */
  setPadding?(inset: Inset): void;
  /** A padded scroller's content extent, insets included (view.ts
   *  syncPaddedRange), for a backend whose own scroll range cannot count the
   *  trailing inset (the DOM: absolutely placed children). Null clears it.
   *  Optional — a backend that derives its range itself never asks. */
  setContentExtent?(w: number | null, h: number | null): void;
  /** Mark this surface as exempt from its PARENT's box-clip (`ignoreClip`):
   *  outside the parent's clip it still paints AND still hits — frame chrome
   *  that straddles the frame (a window's resize halo, a badge poking out of a
   *  clipped card). Parent-scoped: an ancestor's clip above still applies.
   *  Optional — a host/mock backend without clipping may omit it. */
  setIgnoreClip?(on: boolean): void;

  /** Make this surface a scroll container (`on`) or a plain one. When on, it
   *  clips to its box and scrolls the vertical overflow; `onScroll` is called
   *  with the current offset whenever the user scrolls it (DOM: the native
   *  scroll event; canvas: the wheel/touch the compositor routes here), so the
   *  runtime can mirror it into the view's reactive `scrollY`. */
  setScroll?(on: boolean, onScroll: (y: number) => void, onScrolling?: (active: boolean) => void): void;
  /** Is the user's scroll of this scroller finger-driven right now? A host
   *  whose scroll the BROWSER drives says so, because a scroll-offset write
   *  mid-gesture stops its momentum (scroll-anchor.ts holds corrections then).
   *  Optional: a host that moves the scroller itself never needs to. */
  userScrollByTouch?(): boolean;
  /** Is the user holding this scroller's scrollbar right now? A held thumb
   *  maps the pointer onto the scroll range, so the range must hold still
   *  under it (virtualize.ts). Optional: a host without a scrollbar never is. */
  scrollbarHeld?(): boolean;
  /** Windowing-aware AT (materialization.md §2, ruled): expose the LOGICAL
   *  extent and position of a windowed replication so assistive tech hears
   *  "row N of 100,000" without 100,000 nodes existing. `setRowCount` lands
   *  on the block's container surface (null clears when windowing
   *  disengages); `setRowIndex` on each materialized instance (1-based,
   *  null clears). DOM realizes them as aria-rowcount/aria-rowindex;
   *  backends without an AT story may omit them. */
  setRowCount?(n: number | null): void;
  setRowIndex?(i: number | null): void;
  /** What the view is to assistive technology, as the web spells it — a role and
   *  its aria-* states (semantics-dom.ts), or null for none. The DOM writes them
   *  on the view's own element; a host with an accessibility API of its own
   *  builds from the semantic tree instead and may omit this. */
  setSemantics?(attrs: Readonly<Record<string, string>> | null): void;
  /** The language an app's text is in (BCP 47), on its root surface: a page's
   *  own when the app is the page, its root element's when it is embedded. */
  setLanguage?(lang: string): void;
  /** Make this surface a HORIZONTAL scroll container (`on`): it clips its box and
   *  scrolls overflowing width, keeping over-wide content (a code block, a wide
   *  table) inside its box instead of spilling. Vertical overflow stays clipped.
   *  No reactive offset is mirrored (unlike `setScroll`) — it is presentation-only. */
  /** Whether this scroller draws its scrollbar (View.hideScrollbars); false
   *  scrolls the same with no bar. Optional: a host may always show its own. */
  setScrollbar?(on: boolean): void;
  /** The color this scroller's bar stands on (null: none to say), so the bar shows against it. */
  setScrollGround?(color: number | null): void;
  /** Where a scroll may come to rest, per axis, in content offsets (`scrollSnap`);
   *  null on an axis that rests anywhere. */
  setScrollSnap?(x: readonly number[] | null, y: readonly number[] | null): void;
  /** Report how far a finger pulls this pane past its top, while it does (`pullY`); null stops. */
  setPull?(onPull: ((d: number) => void) | null): void;
  /** Draw above the rest of its pane's content (a stuck heading, `onTop`). */
  setOnTop?(on: boolean): void;
  /** Run a plan as the pane around it scrolls (`scrollBehavior`, scroll-behavior.ts): true when this
   *  surface runs it itself; null stops. */
  setScrollPlan?(plan: import("./scroll-behavior.js").ScrollPlan | null): boolean;
  setScrollX?(on: boolean, onScroll?: (x: number) => void, onScrolling?: (active: boolean) => void): void;
  /** Mark this surface as opted OUT of its nearest enclosing scroll regime
   *  (`ignoreScroll` — the third member of the opt-out family): it rides the
   *  scroll frame instead of the content, and contributes nothing to the
   *  scroll range. Realized per altitude: against the viewport when the page
   *  is the regime (top level), against the pane's frame inside a scrolling
   *  view. Optional — a host/mock backend may omit it. */
  setIgnoreScroll?(on: boolean): void;
  /** ROOT surface only: the App's CONTENT EXTENT (the bounding reach of its
   *  visible, non-ignoreScroll children), fed reactively by the App
   *  (view.ts bindPageScroll). The realization of the page scroll: the DOM
   *  root element sizes itself to max(frame, extent) along each declared
   *  scroll axis — the box itself is the scroll range, the document scrolls
   *  it natively, and `overflow: clip` keeps exact frame containment on
   *  every other axis with no per-axis overflow pairs (WebKit collapsed
   *  those — measured on iPad, 2026-07-29). The canvas compositor sizes its
   *  extent strut from the same numbers. The root's gesture default derives
   *  from the realized sizes against the viewport. Optional. */
  setPageExtent?(w: number, h: number): void;
  /** Render a rich-text FLOW into this surface as native content (RichText, the
   *  read-only sibling of setEditable): the DOM backend builds real flowing HTML
   *  — one element per block, inline runs in normal flow — so selection, copy,
   *  find, a11y, and baselines are the platform's, and returns the measured
   *  content height. A backend that can't (Canvas, today) returns -1, and the
   *  RichText class falls back to laying the runs out as child views itself.
   *  `selectable` mirrors the provided value onto the native content; `width`
   *  is the flow width (px) the runs wrap within — passed explicitly so the
   *  measure never depends on the surface's box width having been flushed.
   *  `onResize` is called with the flowed height whenever it later changes —
   *  a web font finishing loading, or the content becoming visible after being
   *  attached inside a momentarily zero-sized ancestor (a page transition) —
   *  since the synchronous return can be 0 in exactly those cases; the RichText
   *  keeps its own height in step so the surrounding stack re-flows. `onLink` is
   *  called with a run's href when a link is activated — the DOM backend makes
   *  link runs real `<a href>` (native affordances) but routes a plain click here
   *  so the app's navigation policy, not the browser, decides.
   *
   *  `onSlots` — present only for content carrying inline views — receives every
   *  slot's measured box whenever the flow is laid out (synchronously here, and
   *  again when a later measurement moves things): the renderer measures, the
   *  model places. A backend that cannot place inline views says so by leaving
   *  `richInlineSlots` unset, and the flow then lays that content out itself. */
  /** (`linkBase`: the folder of the program the flow belongs to, for a link's anchor) */
  setRichContent(blocks: RichNode[], selectable: boolean, width: number, onResize: (height: number) => void, onLink: (href: string) => void, onSlots?: (boxes: Record<string, SlotBox>) => void, linkBase?: string | null): number;
  /** OPTIONAL — true when this backend's native flow lays out a whole DOCUMENT:
   *  the structural nodes (`RichNode` — lists, quotes, rules, code boxes,
   *  tables) as well as paragraphs and headings, in one flowing region. The
   *  rich text then hands it the document as one flow; absent, only runs of
   *  paragraphs and headings are handed over and the structure is built from
   *  views (the canvas). */
  readonly richBlocks?: boolean;
  /** OPTIONAL — the facts a rich text claims from its flow, read off the flow
   *  the renderer laid out: the first line's baseline (null when the flow
   *  opens with no line of text) and the right edge of its widest line, both
   *  in flow-local layout coordinates. Absent, or null, the rich text computes
   *  them by the shared line arithmetic. */
  richMetrics?(): { firstBaseline: number | null; widest: number } | null;
  /** OPTIONAL — true when this backend's native rich flow can hold INLINE VIEW
   *  slots: it reserves each slot's box in the line and publishes where the box
   *  landed (`setRichContent`'s `onSlots`). Absent = it cannot, and a flow whose
   *  content carries inline views takes the manual layout on this backend
   *  instead — correct pixels through a different path, which is what keeps the
   *  feature honest on a native text engine that knows nothing about it. */
  readonly richInlineSlots?: boolean;
  /** OPTIONAL width-only follow-up to `setRichContent`: adopt a new flow width
   *  without re-sending content. For an all-`pre` flow (its lines never rewrap)
   *  the host box still bounds the native horizontal scroller; a `richBlocks`
   *  backend re-wraps the document it holds in place and answers the new
   *  height. A backend without it gets a full render. */
  setRichWidth?(width: number): number | void;
  /** OPTIONAL clamp follow-up to `setRichContent`, for a backend that wraps the
   *  flow ITSELF (`RichText.maxLines`). `maxLines` is how many lines of THIS
   *  flow may show — 0 lifts a clamp, so a re-render is not stuck with the last
   *  one. The model decides the number, because a document is a sequence of
   *  native flows and model-side blocks sharing ONE budget and no engine can see
   *  past its own flow; the engine decides how to end the last line, because it
   *  is the one that wrapped it. Returns the flow's new height, or -1 when the
   *  backend cannot clamp (the canvas path clamps model-side instead). */
  setRichClamp?(maxLines: number): number;
  /** Scroll this surface to the top of its nearest scrolling ancestor — the
   *  imperative companion to `setScroll`, behind `View.scrollIntoView()` (a click-to-
   *  jump index, "scroll this into view"). No-op when nothing above scrolls.
   *  DOM defers to the element's native scrollIntoView (it walks to the scroll
   *  ancestor and does the offset math); the Canvas backend walks to the scroll
   *  container itself, clamps to its content extent, and sets the offset.
   *  `align` "nearest" scrolls the MINIMUM distance that makes the surface
   *  visible — and not at all when it already is (the web's focus-reveal
   *  behavior; keyboard traversal uses it so Tab never lands offscreen).
   *  `inset` (location.md §0.5.4) — the top `inset` px of the scroller are
   *  covered by fixed chrome: scroll-margin-top, on every backend. "start"
   *  lands the view that far below the top; "nearest" counts a view under the
   *  band as hidden and lands it there; the bottom edge is unchanged. DOM
   *  realizes it as scroll-margin-top (native scrollIntoView honors it);
   *  canvas and Mac in their own reveal math. 0/absent = no band. */
  scrollIntoView(align?: "start" | "nearest", smooth?: boolean, inset?: number): void;

  /** OPTIONAL — realize this view's `link` (location.md §0.4) as a REAL
   *  anchor: an `<a href>` overlaying the box (a sibling-overlay, never a
   *  wrapper — interactive children stay valid HTML, the ruled card pattern).
   *  Buys the native contract: status-bar preview, ⌘/middle-click, copy-link.
   *  A plain left click is preventDefault-ed — routing belongs to the input
   *  walk, which follows the reference (view.ts inputSink). "" removes.
   *  `label` seeds the accessible name (aria-label) for content-free links.
   *  Backends without it (canvas, headless) still follow via the router —
   *  they lose only the browser-native affordances. */
  setLink?(href: string, label?: string): void;
  /** A real `<a href>` is in place over this box (setLink realized one): the browser owns
   *  every gesture on it but a plain left click — a modified click opens where the user
   *  asked, and the view does not also follow (view.ts, the click's follow). */
  hasNativeLink?(): boolean;

  /** OPTIONAL — true when this backend measures rich text ASYNCHRONOUSLY (the
   *  DOM's ResizeObserver reports the flowed height after layout, a frame
   *  behind the render — §12.1's measured mechanism). The reveal machinery
   *  reads it to HOLD an anchored arrival while any flow's measurement is
   *  outstanding (location.md §0.5.3, the class-sourced veto). Absent =
   *  synchronous (headless synthetic metrics, canvas font-metric flow). */
  deferredRichMeasure?: boolean;

  /** OPTIONAL — a windowed block's LOGICAL extent when this surface IS the
   *  scroller (rows as direct children of a scrolling Table/DataGrid): the
   *  scroll RANGE must span all N logical rows while only a window of them
   *  exists. DOM realizes it as a zero-width strut; null clears. Without it
   *  the range ends at the last materialized row — the scrollbar treadmill. */
  setVirtualExtent?(h: number | null): void;

  /** Selection phase 2 (2026-08-06): a `selectable = true` CONTAINER becomes
   *  a selection surface — presses on the gaps between its blocks anchor a
   *  native selection like a normal page. DOM-only by nature (native
   *  selection is a DOM affordance); optional so the other realizations
   *  honestly lack it. */
  setSelectableRegion?(on: boolean | undefined): void;
  /** Each run of text is told whether it is selectable, in its style (`TextStyle.selectable`): a host
   *  with no inheritance of its own to carry it from the view that says. */
  readonly tellsSelectable?: boolean;

  /** OPTIONAL — travel with a scroller: re-host this surface's element inside
   *  `host`'s scroll container so the PLATFORM carries it with the scrolled
   *  content (zero-lag chrome that belongs to content — the focus ring around
   *  a row in a pane; the inverse of setIgnoreScroll's sticky frame). null
   *  restores the natural parent. DOM realizes it by reparenting; a backend
   *  without it leaves callers on reactive root-space positioning. */
  travelWith?(host: Surface | null): void;
  /** OPTIONAL — is this surface AWAY FROM HOME (travelWith'd)? A traveled
   *  surface's parentage belongs to its travel host, not to the model tree, so
   *  anything that reasserts model order (View.raise) must leave it where it
   *  is. Absent = this backend never travels = always home. */
  isTraveling?(): boolean;
  /** Set this scrolling surface's own offset — the write half of the
   *  `scrollY`/`scrollX` attributes (setScroll's callback is the read half:
   *  user scrolling mirrors in; a program write pushes out through these).
   *  The schema never listed the pair as readOnly, so a program could always
   *  SAY `strip.scrollX = 200` — it just silently did nothing. Clamped by the
   *  backend to the contained content extent, exactly like a user scroll; a
   *  no-op on a surface that does not scroll that axis. Optional: a minimal
   *  host/mock omits them, so callers optional-call. */
  scrollToY?(v: number, glide?: ScrollGlide): void;
  scrollToX?(v: number, glide?: ScrollGlide): void;
  /** Put back the scroll requests this subtree's scrollers could not take yet
   *  (asked while the tree was still detached, at boot): called once the tree
   *  is in the document. The browser still answers each one. Optional. */
  reassertScroll?(): void;
  /** Place the caret / select a range in this surface's native editable — the
   *  write half of TextInput.select (#22). Both ends are already resolved and
   *  ordered by the caller; the backend clamps to its element's value. A no-op
   *  where no editable exists; optional like the scroll writes. */
  setSelection?(start: number, end: number): void;
  /** The character offset in this surface's native editable at a point in its own frame — where
   *  a press there would put the caret (TextInput.offsetAt). -1 where it cannot say. Optional. */
  textOffsetAt?(x: number, y: number): number;
  /** Replace this surface's native editable text with `text` as the person's own
   *  edit would: the differing range only, through the platform's editing command,
   *  so it is one undoable step (editable-input.ts applyEditableText) — how a
   *  change judged after it landed is corrected. `from` is the text the correction
   *  is of: a host whose element may have changed again since (the Mac's, across
   *  its thread) leaves a newer text alone, which is reported and judged in its
   *  turn. A no-op where no editable exists. */
  applyEditableText?(text: string, from?: string): void;
  /** Reveal a heading anchor INSIDE a native rich-text flow (location.md §6). A
   *  flow coalesces its headings into one element/region, so revealing one is not
   *  a whole-surface `scrollIntoView`. `slug` names the heading; `within` is its
   *  y offset inside this flow (the Canvas renderer knows it; -1 when unknown, the
   *  DOM path, which finds the tagged element instead). DOM: the heading is a real
   *  element carrying `data-anchor` — native `scrollIntoView`. Canvas: clamp the
   *  scroll ancestor to the flow's top plus `within`. Returns whether it revealed
   *  (false ⇒ the anchor isn't in this flow's realized content yet). */
  revealRichAnchor(slug: string, within: number, inset?: number): boolean;
  /** Reflect an `embed` marker onto the surface so a HOST can find this view's
   *  element (data attribute on DOM) and mount foreign content (an editor, a
   *  preview iframe) inside it — the sanctioned seam for embedding non-Declare UI
   *  that must track the view as the page scrolls. Canvas records the marker
   *  and notifies the island sinks (no element — the tenant mounts by SURFACE
   *  COMPOSITION, mountEmbeddedApp); headless/mac keep their own registries. */
  setEmbed(id: string, view?: unknown): void;

  /** OPTIONAL: watch this surface's visibility — the feed behind the
   *  `onScreen` / `visibleRect` / `apparentScale` facts (view.ts). The DOM
   *  backend answers with one shared IntersectionObserver (off the layout
   *  path, viewport-rooted, so a box scrolled out of a FOREIGN page reports
   *  what the page actually shows); a backend without page context omits
   *  this, and the runtime computes the facts itself from the ancestor walk
   *  (exact for everything the language can express). `rect` is the visible
   *  portion in the VIEW's own coordinates (null when off screen); `scale` is
   *  device pixels per local unit — under a non-similar host transform, the
   *  largest axis ratio (the rasterization convention). Replaces any prior
   *  watch on this surface; returns the unwatch. */
  watchVisibility?(cb: (v: { on: boolean; rect: { x: number; y: number; width: number; height: number } | null; scale: number }) => void): () => void;

  /** Re-ask the visibility instrument for CURRENT truth, delivered through
   *  the standing watch. The DOM's IntersectionObserver is an EDGE sensor —
   *  it reports crossings, not levels, so a fully visible box under a
   *  scaling ancestor reports nothing at all — and the runtime calls this
   *  when its own tracked ancestor walk says the answer moved (view.ts
   *  visWake: at once at rest, at the glide's end otherwise). A backend
   *  whose watch already delivers levels (none today) may omit it. */
  refreshVisibility?(): void;

  /** The view's recorded drawing (draw.ts); null clears it. The Canvas
   *  backend replays it during the composite walk; the DOM backend
   *  rasterizes it into this view's own <canvas>, sized by the recording's
   *  bounds. The same list renders identically either way (rule 5).
   *  `owner` is the view drawing it, named by the profiler (profile.ts). */
  setDrawing(list: DisplayList | null, owner?: object): void;
  /** The composed scale a drawing is SEEN at — device pixels per view unit
   *  (ancestor scales × devicePixelRatio), delivered AT REST by the view's
   *  visibility feed (the `apparentScale` fact, view.ts). A backend that holds
   *  a drawing as pixels re-rasterizes at this density so a transformed
   *  drawing is exact once it has been quiet for the beat; one that replays
   *  under the transform (canvas) or describes (mac) has nothing to do. Optional:
   *  only the DOM backend owns a resolution. */
  setRasterScale?(k: number): void;

  /** This view's text run ("" = none) and its style, separately: text is the
   *  hot reactive path (R4 constraints), style the cold one. Text is a
   *  first-class capability — NOT a recording — precisely so the DOM backend
   *  can use real DOM text (native selection/a11y/AA) while the Canvas
   *  backend uses fillText: same metrics and geometry (measure.ts), each
   *  substrate's own rasterizer. */
  setText(text: string): void;
  setTextStyle(style: TextStyle): void;

  /** The view's image — a loaded element (the Image view owns loading, so
   *  the model sees natural size and load timing) — and how it stretches
   *  into the view box. */
  /** The bitmap seam takes a VIDEO as readily as an image: a <video> places
   *  like an <img> on the DOM and `drawImage` accepts it unchanged on canvas,
   *  so a moving picture is the same content kind, not a second one. */
  setImage(image: Bitmap | null): void;
  setImageStretch(stretch: Stretch): void;
  /** Where an aspect-preserving fit sits in the box (graphics-pass.md §4):
   *  `start`/`center`/`end` per axis — CSS object-position on the DOM, the
   *  placement arithmetic on canvas, the fit rect / contentsRect on the Mac. */
  setImageAlign?(alignX: string, alignY: string): void;
  /** Tint (compositing.md §3.4): a color multiplied over the bitmap's ALPHA
   *  — result color = tint, shape = the bitmap's alpha (template-image
   *  rendering; the canvas realizes it as a `source-in` fill, the DOM as a
   *  masked color layer, the Mac as an alpha-mask fill). null = untouched.
   *  Optional — a backend without bitmaps omits it; the seam table says. */
  setImageTint?(color: Color): void;
  /** Nine-slice (Image.slice, nine-slice.ts): the bitmap cut at these insets, its corners kept at
   *  their own size and the rest stretched to the box; null for the plain fit. A renderer without
   *  one stretches the whole bitmap to the box. */
  setImageSlice?(slices: readonly [number, number, number, number] | null): void;

  /** Route pointer input to this surface (null stops it). A surface with a
   *  sink is *interactive*: it owns its geometry box for hit-testing, and
   *  the backend delivers events through the sink in view-local
   *  coordinates. One without a sink is transparent to input — the point
   *  falls through to whatever lies beneath — which is what lets a
   *  decorative child sit over an interactive parent without stealing its
   *  clicks. Pay-per-use: the runtime only calls this for views that
   *  declare pointer handlers, so a handler-free tree never pays for input
   *  beyond the walk that skips it. */
  setInput(sink: InputSink | null, wants?: InputWants): void;

  /** Make this surface a native editable text field (spec), or clear it (null).
   *  The backend creates/positions/styles the native element and wires its
   *  edit/focus callbacks; geometry follows the surface box. Layer 3. */
  setEditable(spec: EditableSpec | null): void;

  /** Give (true) or remove (false) DOM focus to the editable element, driven by
   *  the Declare focus service so keyboard focus and the platform caret agree.
   *  No-op if this surface is not editable. */
  activateEditable(active: boolean): void;

  /** Parent `child`'s surface beneath this one, before `before` (null = at
   *  the end), mirroring the view tree — child order is paint order, and
   *  since R8 the tree mutates (replication), so parenting is positional.
   *  Re-inserting a surface that is already a child MOVES it (a data
   *  reorder moves live subtrees; it never rebuilds them). */
  insertChild(child: Surface, before: Surface | null): void;

  /** Detach and release this surface. */
  destroy(): void;
}

/** Creates surfaces and roots the tree on the page. A new backend (Canvas,
 *  or off-web, a native kernel) is added by implementing this and Surface —
 *  View and Node do not change. */
export interface RenderBackend {
  /** Create an unparented surface for one view. */
  createSurface(): Surface;

  /** Root the tree's top surface into a host element on the page. (DOM:
   *  append the element. Canvas: host a <canvas> and start its render loop.) */
  attachRoot(host: HTMLElement, root: Surface): void;

  /** A view hidden when it attaches gets no surface of its own until it is
   *  first shown (deferred-surface.ts): the renderer has per-view elements
   *  worth not making for what nobody has seen. */
  readonly defersHidden?: boolean;
}

// ── island slot notifications (the host's registration seam) ─────────────────
//
// One registry for EVERY backend: a slot mark/re-mark (Surface.setEmbed)
// notifies the registered sinks, replaying live islands on registration so a
// host that wires up after first render misses nothing. The event carries the
// VIEW always and the ELEMENT only where one exists — the DOM backend's boxes
// mount foreign content into elements; the canvas backend's islands have no
// element, and their Declare tenants mount by surface composition instead
// (boot.ts mountEmbeddedApp — the mac backend's own pattern). This replaced a
// dom-backend-private registry when islands stopped being a DOM-only story.

export interface IslandSlotEvent {
  /** The island view (runtime View — typed loosely to keep this module leaf-ish). */
  view: unknown;
  /** The island's DOM element, when the backend has one; null on canvas. */
  el: HTMLElement | null;
  /** The slot marker, `"run:name|k=v"` style; "" when the island cleared it
   *  (the host ends what it mounted there). */
  slot: string;
}

const islandSinks = new Set<(ev: IslandSlotEvent) => void>();
const liveIslands = new Map<unknown, IslandSlotEvent>();

/** @internal Backends call this from setEmbed (mark, re-mark, or clear). */
export function notifyIslandSlot(ev: IslandSlotEvent): void {
  // an island torn down without clearing its slot leaves as the next one comes
  for (const v of liveIslands.keys()) if ((v as { $tornDown?: boolean }).$tornDown === true) liveIslands.delete(v);
  if (ev.slot === "") liveIslands.delete(ev.view);
  else liveIslands.set(ev.view, ev);
  // a cleared slot is heard too: the host ends the program the island hosted
  for (const s of islandSinks) s(ev);
}

/** Register an island sink — one per booting host, and a page may boot several
 *  apps, so this is a set: every sink hears every slot and scopes itself.
 *  Replays the live islands immediately; returns the unregister. */
export function onIslandSlot(cb: (ev: IslandSlotEvent) => void): () => void {
  islandSinks.add(cb);
  for (const ev of liveIslands.values()) cb(ev);
  return () => islandSinks.delete(cb);
}
