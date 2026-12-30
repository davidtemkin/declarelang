import { type Affine } from "./affine.js";
import type { MaskSpec, Surface, RenderBackend, InputSink, EditableSpec, RichNode, SlotBox, Stretch, InputWants } from "./backend.js";
import type { DisplayList } from "./draw.js";
import { type TextStyle } from "./measure.js";
import { type BoxStroke, type Fill, type Filter, type Inset, type Radius, type Shadow } from "./value.js";
import { type HitTarget } from "./input.js";
import { type SceneSurface } from "./scene-walk.js";
export declare const OP: {
    readonly CREATE: 1;
    readonly DESTROY: 2;
    readonly INSERT: 3;
    readonly ROOT: 4;
    readonly GEOM: 5;
    readonly FILL: 6;
    readonly GRADIENT: 7;
    readonly RADIUS: 8;
    readonly STROKE: 9;
    readonly SHADOW: 10;
    readonly VISIBLE: 11;
    readonly OPACITY: 12;
    readonly SCALE: 13;
    readonly CLIP: 14;
    readonly BOXCLIP: 15;
    readonly TEXT: 16;
    readonly TEXTSTYLE: 17;
    readonly DRAW: 18;
    readonly IMAGE: 19;
    readonly STRETCH: 20;
    readonly SCROLL: 21;
    readonly SCROLLPOS: 22;
    readonly CURSOR: 23;
    readonly EDIT: 24;
    readonly EDITFOCUS: 25;
    readonly RICH: 26;
    readonly RICHSCROLL: 27;
    readonly EMBED: 28;
    readonly IGNORECLIP: 29;
    readonly SCROLLX: 30;
    readonly SCROLLXPOS: 31;
    readonly PAGEFILL: 32;
    readonly IGNORESCROLL: 33;
    readonly RICHWIDTH: 34;
    readonly BLEND: 35;
    readonly BACKDROP: 36;
    readonly TINT: 37;
    readonly ROTATE: 38;
    readonly MEDIA: 39;
    readonly EDITSEL: 41;
    /** The host's scroll process (scrolling.md "The scroll process"): a view
     *  that claims the wheel (`onWheel`) so the host's walk hands it the stream
     *  instead of scrolling; and a glide request — (axis, to, duration, bezier). */
    readonly WHEELCLAIM: 42;
    readonly SCROLLGLIDE: 43;
    /** The filter tier (graphics-pass.md §1): the node's own painted subtree
     *  through `layer.filters` (+ the layer's own shadow for a shadow-of-alpha). */
    readonly FILTER: 44;
    /** The soft mask (graphics-pass.md §2): a gradient's alpha, or a stencil node's painted alpha. */
    readonly MASK: 45;
    /** The whole paint transform as one affine (graphics-pass.md §5): a b c d e f, y-down local space. */
    readonly TRANSFORM: 46;
    /** Where a contain/cover fit sits in the box: alignX alignY tokens. */
    readonly IMAGEALIGN: 47;
    /** The third dimension: rotateX rotateY translateZ backfaceHidden — or null (LayerTree case 48). */
    readonly TRANSFORM3D: 48;
    /** This node is the eye for its children: perspective px (0 = none) (case 49). */
    readonly PERSPECTIVE: 49;
    /** How the node's subtree resamples its images and drawings: "smooth" or "pixelated" (case 50). */
    readonly SCALING: 50;
    /** A change judged after it landed, corrected: (from, text) — applied as one
     *  undoable edit while the field still holds `from` (case 51). */
    readonly EDITAPPLY: 51;
    /** Whether a scroller shows its bars: 1 or 0 (case 52). */
    readonly SCROLLBAR: 52;
    /** Paint above the siblings that are not: 1 or 0 (case 53). */
    readonly ONTOP: 53;
    /** Hold at an edge as a pane scrolls (`Scroll.stays`): (pane id, 1 = y / 0 = x, from, to, shift0,
     *  shift1), or null (case 54). */
    readonly STAY: 54;
    /** Where a scroll may rest: (xs | null, ys | null), content offsets (case 55). */
    readonly SNAP: 55;
    /** The cuts of a nine-slice image, in from its top, right, bottom and left, or null (case 56). */
    readonly SLICE: 56;
};
type Glide = {
    duration?: number;
    easing?: string;
};
/** The host side of the bridge — provided by the Swift shell before boot. */
export interface MacHost {
    /** Apply one settle's ops (a JSON array of arrays) inside one CATransaction. */
    /** The same, with the GEOMETRY ops as binary records (flushOps): `geoms`
     *  holds `n` records of [seq, id, x, y, width, height], `seq` being the JSON
     *  op index the record precedes — the host applies both in that one order. */
    commitGeom?(json: string, geoms: Float64Array, n: number): void;
    commit(json: string): void;
    /** Measure text: returns [width, ascent, descent, capAscent]. Cold path. */
    measure(text: string, font: string, letterSpacing: number): number[];
    /** Natural size of a loaded image handle: [w, h]. */
    imageSize(handle: number): number[];
    /** Finish a drawing, handed over in its binary form (encodeRecording) with its
     *  bounds, at `density` device px per view unit. Answers a handle for the
     *  DRAW op to carry: > 0 = a bitmap made now, < 0 = the host describes the
     *  recording as layers, 0 = nothing could be made. Runs on the calling
     *  (runtime) thread; the recording crosses once. */
    drawRaster?(id: number, nums: Float64Array, at: Uint32Array, strs: readonly string[], bx: number, by: number, bw: number, bh: number, density: number, pixelated: number): number;
    /** Read back a native editable's current value (focus/blur sync). */
    editValue?(id: number): string;
    /** Lay a rich-text flow out natively and answer its height (cold path). */
    /** Each answers what the flow says of itself: [its height, its first line's baseline (-1: none), its
     *  widest line's right edge, its inline views' boxes as JSON ("": none)]. */
    /** False on a host with no text engine that lays a whole document out (gpu/remote-host.ts): it is
     *  given the document as views, and none of the `rich…` calls below. */
    readonly laysRichText?: boolean;
    richLayout(id: number, blocksJson: string, selectable: boolean, width: number): RichFacts;
    richWidth(id: number, width: number): RichFacts;
    richFacts(id: number): RichFacts;
    /** How far down its flow a heading is, by slug (-1: none). */
    richAnchor(id: number, slug: string): number;
    /** Clamp a laid-out flow to `lines` (0 lifts it); answers the new height, or
     *  -1 when that node has no flow. */
    richClamp(id: number, lines: number): RichFacts;
}
/** The host's frame is done — its callbacks run and settled (`__declareFrameEnd`, called by the
 *  Mac host once a frame's callbacks and their microtasks have run): what changed is sent now,
 *  to be shown at the next refresh, rather than by the next frame's callbacks a refresh later. */
export declare function macFrameEnd(): void;
/** How many ops the current (unflushed) settle produced — benchmarks only. */
export declare function countOps(): number;
/** The serialized size of the pending buffer, for measuring the crossing. */
export declare function peekOps(): number;
export declare function onMacFlush(f: (() => void) | null): void;
export declare function flushOps(): void;
/** A recording in the form the host reads. */
export declare function encodeRecording(list: DisplayList): {
    nums: Float64Array;
    at: Uint32Array;
    strs: string[];
};
declare class MacSurface implements Surface, SceneSurface {
    readonly id: number;
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
    opacity: number;
    cursorStyle: string;
    scaleK: number;
    pivotX: number;
    pivotY: number;
    rotationDeg: number;
    scrolls: boolean;
    scrollOffset: number;
    private onScrollCb;
    private onScrollXCb;
    private onScrollingCb;
    /** The host's `userScrolling` fact as last reported, and whether a GESTURE
     *  (a trackpad stream, its momentum, a bar drag) owns the offset right now —
     *  a request during it is dropped (arbitration rule 1). Both arrive per
     *  frame through macScrollFacts; the model never infers them. */
    scrollingLive: boolean;
    /** The host's scrollbar thumb is held (scrollbarHeld). */
    private barLive;
    scrollbarHeld(): boolean;
    gestureLive: boolean;
    /** A program request past the end this surface knew when it came: settled at the flush. */
    wantY: number | null;
    /** Where this surface lived before travelWith moved it (null = at home). */
    private travelHome;
    parent: MacSurface | null;
    readonly children: MacSurface[];
    ignoresClip: boolean;
    sink: InputSink | null;
    /** What the view declared it wants (dbl / hold / touch) — see setInput. */
    wants: InputWants | undefined;
    /** path clip (path data) and box clip — kept for the HIT walk, which must
     *  subtract exactly what the paint does. */
    private clipData;
    private boxClip;
    /** The corner radius, for a box clip's hit shape. */
    private radius;
    scrollsX: boolean;
    scrollXOffset: number;
    /** The extent last PUBLISHED to the host, per axis — what its scrollbar is
     *  currently sized from. `-1` is "never published", so the first sweep after
     *  a scroller appears always states its range. */
    publishedExtent: number;
    publishedExtentX: number;
    /** Set when this surface hosts native rich content: its height is answered
     *  by the host's text layout, and its hit region is the box (the overlay
     *  owns interior selection). */
    private richHeight;
    constructor();
    setX(v: number): void;
    setY(v: number): void;
    setWidth(v: number): void;
    setHeight(v: number): void;
    private geom;
    /** The MODEL frame, kept apart from the realized box: an EMBEDDED app root
     *  realizes LARGER than its frame along a declared scroll axis — the DOM's
     *  applyRootSize, where the root element grows to the page extent and the
     *  island's scroll box pans over it. A virtual range alone is not enough:
     *  it gave the island somewhere to scroll TO, but the root still clipped at
     *  its frame, so the revealed region was bare host ("scrolling birds in a
     *  desktop window goes black"). The model's width/height are untouched —
     *  realization only. Top level (no parent surface) nothing grows; the page
     *  itself is the scroller there. */
    private frameW;
    private frameH;
    realizeSize(): void;
    /** The last realized SOLID fill, as css — attachRoot reads it to paint the
     *  page behind a top-level app (the DOM/canvas attachRoot rule, mirrored).
     *  Solid fills only, exactly like the canvas mirror: a gradient app ground
     *  gets no page echo there either. */
    fillCss: string | null;
    setFill(fill: Fill): void;
    setCornerRadius(r: Radius): void;
    /** The border: one ring as (width, color), the layer's own border; four
     *  sides that differ as eight args, top first, which the host paints as
     *  bands the way stroke-sides.ts does for the other two renderers. */
    setStroke(s: BoxStroke): void;
    setShadow(sh: Shadow | null): void;
    setVisible(v: boolean): void;
    setOpacity(o: number): void;
    /** The schema token rides the wire verbatim; the Swift side maps it to a
     *  CIFilter for `layer.compositingFilter` (public on macOS — LayerTree
     *  case 35). A compositing filter rides the layer, not the order, so the
     *  restack/clipHost machinery is untouched. */
    setBlend(mode: string): void;
    /** The frost, natively (LayerTree case 36): the Swift side samples the
     *  layers beneath the node's padded region (CALayer.render(in:)), filters
     *  in encoded sRGB (the DrawReplay color-space precedent) and lands the
     *  result as a masked layer under the node's own fill. [blur, saturate]
     *  ride the wire; null clears. */
    setBackdrop(spec: readonly Filter[] | null): void;
    /** The view's own painted subtree, filtered as a group — LayerTree case 44:
     *  Core Image on the node's own layer (`layer.filters`), which macOS 26 still
     *  honours (frostprobe2), plus the layer's own shadow for `shadow(…)`. */
    setFilter(list: readonly Filter[] | null): void;
    /** The mask — LayerTree case 45: a CAGradientLayer as `layer.mask`, or the
     *  stencil node's subtree rendered to a bitmap at its box (re-rendered per
     *  commit, the frost's epoch rule). A stencil not yet attached sends
     *  nothing; its own attach re-pushes through the model (View.flush). */
    setMask(spec: MaskSpec | null): void;
    setCursor(c: string): void;
    /** No CSS pointer-events natively: the hit walk is ours, so an inert
     *  surface simply drops its sink (setInput(null)) — this is a no-op kept
     *  for protocol completeness. The carved-sink rule needs nothing here
     *  because nothing but our own walk ever hit-tests. */
    /** Consulted by hit() below — the walk decides, so the walk must know. */
    pe: string;
    setPointerEvents(mode: string): void;
    /** Rotation rides its own op; the pivot arrives via SCALE (the runtime
     *  always pushes both — view.ts pushTransform), and the Swift side folds
     *  both into one CATransform3D (applyScale). */
    setRotation(deg: number, _px: number, _py: number): void;
    /** Invert the paint transform (scale, then rotation, about the shared
     *  pivot) — the hit/cursor/wheel walks' transform term, the same inverse
     *  interaction.ts toChildLocal applies (the ONE-WALK rule). */
    invertTransform(lx: number, ly: number): [number, number];
    /** The whole paint transform about the pivot (affine.ts). The similarity
     *  setters rebuild it; setTransform hands it over whole and the Swift side
     *  folds it into one CATransform3D (case 46). */
    xform: Affine;
    spec3D: {
        rotateX: number;
        rotateY: number;
        translateZ: number;
        backfaceHidden: boolean;
        perspective: number;
        originX: number;
        originY: number;
    } | null;
    setTransform3D(spec: typeof this.spec3D): void;
    setPerspective(px: number): void;
    setTransform(m: Affine, px: number, py: number): void;
    setScale(scale: number, px: number, py: number): void;
    /** The composed scale a drawing is seen at, at rest (backend.ts). The host
     *  DESCRIBES most recordings as layers, which the render server rasterizes
     *  under any transform; the remainder — text, focal radials, filters — it
     *  rasters into a bitmap at the backing scale, and that bitmap was stretched
     *  under a view scale. This hands the host the density to raster that
     *  remainder at, the same fix the DOM backend makes for the same softness. */
    /** `scaling` (backend.ts). The host shows a pixelated subtree's image and
     *  drawing layers through the nearest-pixel filter (LayerTree case 50); the
     *  drawings below are remade, at one pixel per unit or back at the scale. */
    private scalingMode;
    setScaling(mode: string): void;
    /** Under a `pixelated` view: this one or an ancestor. */
    pixelated(): boolean;
    setRasterScale(k: number): void;
    setClip(pathData: string | null): void;
    setBoxClip(on: boolean): void;
    /** The content inset (`View.padding`). Nothing crosses to the host: the
     *  leading half already rode over in the children's own POS ops (view.ts
     *  shifts the position on its way to the seam), and the trailing half is
     *  consumed HERE, in the extent this side computes and sends with every
     *  SCROLLPOS — a padded scroller stops the full bottom inset past its last
     *  child. */
    private padBottom;
    private padRight;
    setPadding(inset: Inset): void;
    setIgnoreClip(on: boolean): void;
    /** Fixed chrome: this surface does not ride its scroller's content. The host
     *  realizes it by hosting the layer on the scroller's OWN layer rather than
     *  the content layer that translates — the same escape shape `setIgnoreClip`
     *  uses, one property over.
     *
     *  Was absent entirely until 2026-08-05, which the seam table (test/seam.test.mjs)
     *  had recorded as a GAP and gate-baseline.json had sized: `ignorescroll`'s
     *  1.17% structural figure WAS this hole, since no pixel test can see an
     *  absence unless something is actually scrolled under the pinned thing. */
    /** Retained for the wheel walk (wheelTo): pinned chrome reads FRAME
     *  coordinates, not the scrolled content's. The Swift side owns the
     *  visual realization; this is the model's copy of the same fact. */
    ignoresScroll: boolean;
    setIgnoreScroll(on: boolean): void;
    /** Above its siblings (a view that ignores the scroll or stays, or was raised over one): painted,
     *  and hit, after them. */
    onTop: boolean;
    setOnTop(on: boolean): void;
    /** `scrollBehavior` (scroll-behavior.ts). A view that STAYS at an edge is held there by the host, in
     *  the frame that scrolls its pane; its shift is worked out here too, for the hit walk. A change
     *  needs nothing: its attributes follow the scroll as the program's values do. */
    private stay;
    setScrollPlan(plan: import("./scroll-behavior.js").ScrollPlan | null): boolean;
    drawnShift(): readonly [number, number];
    /** `scrollSnap`: the host lands a scroll on one of these (LayerTree.snapTarget). */
    setScrollSnap(x: readonly number[] | null, y: readonly number[] | null): void;
    /** `hideScrollbars`: the pane scrolls as ever, with no bar drawn or grabbed. */
    setScrollbar(on: boolean): void;
    /** An app ROOT (top-level or an island tenant) — roots keep to their frame
     *  and never self-scroll (the DOM's applyScrollStyle root branch). Stamped by
     *  attachRoot / mountEmbed, which run AFTER attach's scrolls push — so the
     *  push guards on it for any later re-push. */
    appRoot: boolean;
    /** The DECLARED axes, recorded before the root guard: a tenant root never
     *  self-scrolls, but its declared axis still decides whether its page
     *  extent grows the ISLAND's scroll range (contentExtent) — the DOM's
     *  scrollYOn/scrollXOn, which applyScrollStyle records even on the root
     *  branch. attach's scrolls push runs before mountEmbed retires the root,
     *  and a later re-push updates these through the guard. */
    wantsScrollY: boolean;
    wantsScrollX: boolean;
    setScroll(on: boolean, onScroll: (y: number) => void, onScrolling?: (active: boolean) => void): void;
    /** The horizontal regime — the host translates the content layer on x
     *  exactly as on y, and its facts (`scrollX`) arrive through the same
     *  per-frame report. (The Files browser's column strip is the corpus case:
     *  its reveal needs the axis, and `scrollIntoView` reveals on both.) */
    setScrollX(on: boolean, onScroll?: (x: number) => void, onScrolling?: (active: boolean) => void): void;
    notifyScrollX(x: number): void;
    /** The host's per-frame report lands here (macScrollFacts): the offsets it
     *  moved, and the `userScrolling`/gesture state of its process. */
    hostFacts(y: number | null, x: number | null, scrolling: boolean, gesture: boolean, bar?: boolean): void;
    /** Travel with a scroller (the FocusRing's ride): re-home in the model
     *  tree — the INSERT op re-parents the layer onto the scroller's content
     *  layer, so the host's own translate carries it, last = above the rows. */
    travelWith(host: Surface | null): void;
    isTraveling(): boolean;
    /** The widest a child reaches — the horizontal twin of contentExtent().
     *
     *  RECURSES, because this stands in for the DOM's `scrollWidth`, which
     *  measures where the content actually ends rather than what the immediate
     *  child declares. The Files strip is exactly that case: its row's declared
     *  width lags the columns inside it, so a shallow sum said the content fit
     *  and no column ever slid into view. A child that clips (or scrolls on this
     *  axis) contains its own overflow, so the walk stops there — again as the
     *  DOM does. */
    contentExtentXPublic(): number;
    /** Set the vertical offset and notify, for the smooth-reveal animation. */
    setScrollOffset(v: number): void;
    /** The scroll VIEWPORT — this box, except for the PAGE ROOT, whose box is
     *  the App's own size while the WINDOW is what it scrolls in (the DOM's
     *  document scroll). The window size is what `__declareResize` last handed
     *  the shim (innerWidth/innerHeight). Weather's phone dialect declares its
     *  App 2652 tall: clamped against its own box the page had a 40px range. */
    get viewportH(): number;
    get viewportW(): number;
    /** The page's scrollable extent: the larger of the box and its content. */
    pageExtentY(): number;
    pageExtentX(): number;
    private contentExtentX;
    /** Reveal this surface within its nearest HORIZONTALLY scrolling ancestor. */
    private revealX;
    setText(text: string): void;
    setTextStyle(style: TextStyle): void;
    /** The recording last handed down. */
    private drawing;
    /** The density the visibility feed last reported (ancestor scales × dpr); 0 = dpr. */
    private rasterScale;
    /** The density of the bitmap on screen; 0 = described, or none. */
    private bitmapK;
    /** A mask renders this surface: its drawing is made even while hidden. */
    isStencil: boolean;
    setDrawing(list: DisplayList | null): void;
    /** Shown on screen as far as the tree says: itself and every ancestor visible. */
    shownAnywhere(): boolean;
    finishDrawing(): void;
    setImage(image: unknown | null): void;
    setImageStretch(stretch: Stretch): void;
    /** Nine-slice (nine-slice.ts): the host lays out the nine parts (LayerTree.placeSlices). */
    setImageSlice(slices: readonly [number, number, number, number] | null): void;
    setImageAlign(ax: string, ay: string): void;
    /** Tint (compositing.md §3.4): the color rides as CSS text; the Swift side
     *  re-derives the bitmap as an alpha-mask fill (LayerTree case 37). */
    setImageTint(color: number | null): void;
    /** Rich text: TextKit lays the WHOLE document out — its lists, quotes, code and tables too — as one
     *  flow (Overlays.swift), as the browser does on the web. Synchronous, like the DOM's: the flow's
     *  height is a fact this settle needs, or a flow would stand at height 0 for a frame and its siblings
     *  on top of it. An image or a face landing later sends the new height through onResize. */
    get richBlocks(): boolean;
    readonly tellsSelectable = true;
    readonly richInlineSlots = true;
    private richFacts;
    setRichContent(blocks: RichNode[], selectable: boolean, width: number, onResize: (height: number) => void, onLink: (href: string) => void, onSlots?: (boxes: Record<string, SlotBox>) => void): number;
    /** The flow re-wrapped at a new width: its new height. */
    setRichWidth(width: number): number;
    /** `direction` as set on this view ("" : inherited). A Text and a field are given theirs worked out. */
    private direction;
    setDirection(d: string): void;
    private readsRight;
    private tookFacts;
    richMetrics(): {
        firstBaseline: number | null;
        widest: number;
    } | null;
    /** The flow's LINE CLAMP (`RichText.maxLines`). Synchronous like `richLayout`
     *  and for the same reason: the clamped height is a fact this settle needs,
     *  since everything stacked below the flow is placed from it. The model says
     *  HOW MANY lines (it owns the budget across the whole document); TextKit
     *  decides where the last one ends, being the thing that wrapped it. */
    setRichClamp(maxLines: number): number;
    /** Called from the host when a rich flow's laid-out height is known. */
    applyRichHeight(h: number): void;
    /** A REQUEST on y/x (scrollTo/scrollToX) — clamped like every other write.
     *  Plain: the offset lands in the model and crosses as SCROLLPOS, the host
     *  moving the layer this frame. With a glide: the HOST animates it
     *  (SCROLLGLIDE — its own display-link tween on the program's curve) and the
     *  facts arrive per frame as it moves. A gesture in flight owns the offset:
     *  the request is dropped (arbitration rule 1). Equal = inert — the fact's
     *  own echo through the attribute push must never cancel a live glide. */
    scrollToY(v: number, glide?: Glide): void;
    scrollToX(v: number, glide?: Glide): void;
    scrollIntoView(align?: "start" | "nearest", smooth?: boolean, inset?: number): void;
    /** A heading of the flow brought to the top of its scroller (location.md §0.5); false until the flow
     *  has it. (`within`: where it is, when the document is views of the runtime's own.) */
    revealRichAnchor(slug: string, within: number, inset?: number): boolean;
    /** An embed marker (DOMIsland's `slot`, and so AppIsland's `run:…` key).
     *  Natively nothing mounts into an element — the host reads the pending
     *  markers and inserts a child app's ROOT SURFACE here, so the tenant
     *  lands in this very layer tree (mountEmbed below). */
    setEmbed(id: string, view?: unknown): void;
    /** The sink, plus WHAT THIS VIEW ASKED FOR.
     *
     *  `wants` is not decoration: the shared router reads `wantsDoubleClick` off the hit
     *  target to decide whether to HOLD a click for the double-click window, and
     *  `wantsHold` to arm the hold timer. A backend that drops it silently loses
     *  onDoubleClick and onHold — the DOM backend keeps the same fact in a WANTS map
     *  and spreads it onto every hit target, so this mirrors it exactly.
     *  `wantsTouch` is recorded for symmetry; a Mac mouse never reports fingers. */
    setInput(sink: InputSink | null, wants?: InputWants): void;
    setEditable(spec: EditableSpec | null): void;
    activateEditable(active: boolean): void;
    /** TextInput.select's write half (#22) — the overlay clamps and applies. */
    setSelection(start: number, end: number): void;
    /** A change the field judged once it had landed, corrected in the native field. */
    applyEditableText(text: string, from?: string): void;
    insertChild(child: Surface, before: Surface | null): void;
    destroy(): void;
    /** Content extent for scrolling: the furthest child bottom. */
    /** The DOM's `scrollHeight`: where the content ends, descendants included
     *  (see contentExtentX for why the walk has to go deeper than the children). */
    /** A windowed block's LOGICAL extent — the DOM backend's strut, as a floor.
     *
     *  A virtualized collection materializes ~a viewport of rows, so the walk
     *  below measures the WINDOW and the scroller's range would cover only the
     *  rows currently realized: dragging the thumb to the end lands mid-collection.
     *  The DOM realizes the floor as an inert zero-width strut child whose height
     *  IS the range; there is no reason to fake a child here, because the extent
     *  is computed rather than measured — a floor says the same thing directly.
     *  `null` clears it (the block stopped virtualizing). */
    /** ROOT only (backend.ts): the App's reactive content extent. The DOM
     *  realizes this by GROWING the root element along each declared scroll
     *  axis — an enclosing island's `overflow: auto` then scrolls it. The
     *  native mirror is realizeSize: an embedded root's box grows the same
     *  way, so the island's extent walk sees the range AND the content below
     *  the fold is actually there to reveal. Top level it is moot — the root
     *  has no parent surface and nothing grows. */
    private pageExtentW;
    private pageExtentH;
    setPageExtent(w: number, h: number): void;
    private virtualExtent;
    setVirtualExtent(h: number | null): void;
    /** Content extent along y (scene-walk.ts contentExtentOf). */
    contentExtent(): number;
    /** The press target under a point in this surface's parent coordinates —
     *  the shared scene walk (scene-walk.ts). Its cursor is the one shown. */
    hit(px: number, py: number): HitTarget | null;
    /** The hit walk again, narrating each step. */
    trace(px: number, py: number): void;
    clips(): boolean;
    insideClip(lx: number, ly: number): boolean;
    extentFloor(): number;
    trailingInset(axis: "x" | "y"): number;
    /** The wheel CLAIM walk (scene-walk.ts wheelWalk): the nearest `onWheel`
     *  claimant hears the stream unless a nearer scroller owns it. */
    wheelTo(px: number, py: number, deltaX: number, deltaY: number, pinch: boolean): "claimed" | "scroller" | null;
}
/** A flow's own numbers (MacHost.richLayout). */
type RichFacts = readonly [height: number, baseline: number, widest: number, slots: string];
/** A surface's absolute origin in the ROOT app's coordinate space.
 *
 *  An embedded child needs this to convert the host's pointer into its own
 *  space — the web reads `host.getBoundingClientRect()` for exactly this, and
 *  natively there is no element to ask, so the surface tree answers instead.
 *  A scrolling ancestor shifts everything inside it, so its offset comes off
 *  the sum (the same arithmetic LayerTree.absY does). */
export declare function surfaceOrigin(id: number): [number, number];
/** Publish a mounted child app's `appName` onto its island's `childName`.
 *
 *  The reverse of the `env` channel: the desktop's AppWindow titles itself by
 *  the child, so the Viewer's window is named for the file it is showing and
 *  follows in-app navigation. The DOM backend does this from one self-retiring
 *  rAF loop over the slot boxes; natively the island runner already has a
 *  per-tenant follow loop, so it calls this. */
export declare function publishChildName(islandId: number, name: string): void;
/** The island markers currently declared — the host mounts a child program
 *  into each (AppIsland), and re-reads because a slot is a constraint. */
export declare function embedsPending(): {
    id: number;
    slot: string;
}[];
/** The island VIEW behind a surface id — what the bridge links against
 *  (mac-boot's mountCompiled calls linkIslandTenant on it, so the native
 *  runner speaks the same `external` facts and post/onPost verbs as every
 *  other host; islands design, 2026-08-20). */
export declare function islandViewById(id: number): unknown;
/** Insert a child app's root surface into an island's surface. No coordinate
 *  sync and no second input router: the tenant is an ordinary subtree, so the
 *  paint and hit walks reach it exactly as they reach anything else. */
export declare function mountEmbed(islandId: number, childRoot: Surface): void;
/** Tear down whatever tenant an island is already hosting.
 *
 *  `mountEmbed` INSERTS, so a remount used to stack a second copy of the app on
 *  top of the first — the Viewer changes its env when you switch Reader/Source,
 *  which is a remount, so its document ended up drawn two and three times over
 *  itself at different sizes. An island hosts one tenant; evicting the old one
 *  is part of mounting the new. */
export declare function clearEmbed(islandId: number): void;
/** The scene model for a surface id (the host reads box geometry to size a
 *  mounted tenant). */
export declare function surfaceById(id: number): {
    width: number;
    height: number;
} | null;
/** A CHROME surface: host-owned, inserted as the root's last child so it paints
 *  and hit-tests above everything the running program has.
 *
 *  The native answer to the DOM's overlay host (`inspector-boot` appends a
 *  viewport-covering div beside the app). Nothing in the program declares this
 *  — it belongs to the host, which is what lets the Inspector be chrome ABOUT a
 *  program rather than something inside it. An app mounted into it reaches
 *  input by the ordinary walk, in the ordinary order: topmost first, falling
 *  through wherever the chrome states `pointerEvents = "none"`.
 *
 *  Returns null before a root is attached. `sizeOverlay` keeps it on the
 *  window; `dropOverlay` removes it. */
export declare function createOverlaySurface(): Surface | null;
/** The root's live box — an overlay tracks the window through it. */
export declare function rootBox(): {
    width: number;
    height: number;
} | null;
export declare function provideHitPath(fn: (d: string, x: number, y: number) => boolean): void;
export declare class MacBackend implements RenderBackend {
    root: MacSurface | null;
    createSurface(): Surface;
    /** No HTMLElement here: the "host" is the native window's root layer. The
     *  root surface is named to the Swift side, and input routing starts. */
    attachRoot(_host: unknown, root: Surface): void;
}
/** Set a NAMED surface's scroll offset — the scrollbar drag.
 *
 *  Dragging a thumb is not a wheel gesture: it addresses one specific scroller,
 *  the one the thumb belongs to. Routing it as a delta at a point would re-run
 *  the geometric wheel walk and could land on a nested scroller that happens to
 *  sit under the bar. The clamp is the same one every other write uses, so the
 *  offset stays inside the content however far the pointer is dragged. */
export declare function macScrollTo(id: number, y: number, x?: number | null): void;
/** Narrate the hit walk at a point — a diagnostic for "nothing is hittable here". */
export declare function macTraceHit(x: number, y: number): void;
/** The wheel CLAIMANT delivery (App.swift → LayerTree.wheel → `__declareWheel`):
 *  the host's own walk found an `onWheel` view nearest under the point and
 *  hands it the stream here — `pinch` true for a trackpad magnify or a
 *  ctrl+wheel (the web's spelling of desktop pinch, so `e.pinch` zoom math
 *  written for Chrome runs unchanged). Scrolling never comes through here any
 *  more: a wheel over a scroller is the HOST's process, and what it moved
 *  arrives as facts (macScrollFacts). */
export declare function macWheel(x: number, y: number, dx: number, dy: number, pinch: boolean): void;
/** The host's per-frame scroll report (`__declareScrollFacts`): rows of
 *  [id, y|null, x|null, scrolling, gesture, bar held] for every surface its process
 *  moved or whose state changed this frame — written AFTER the frame that
 *  showed them (scrolling.md: the settle never delays the motion). */
export declare function macScrollFacts(batch: unknown): void;
export declare function macRichHeight(id: number, h: number): void;
export declare function macRichLink(id: number, href: string): void;
/** A change has landed in the native field: `checked` when the host asked
 *  `admit` about it before it did (macEditAdmit), else the field judges it now. */
export declare function macEditInput(id: number, value: string, checked?: boolean): void;
/** The host asks, before a change lands, what the field makes of the text it
 *  would produce: that text, a rewrite, or null to refuse it. */
export declare function macEditAdmit(id: number, text: string): string | null;
export declare function macEditFocus(id: number, focused: boolean): void;
export declare function macEditEnter(id: number): void;
export declare function macEditSelect(id: number, start: number, end: number): void;
export {};
