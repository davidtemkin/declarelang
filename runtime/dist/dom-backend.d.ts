export { localPoint, watchScrolling, setPageScrollWatch, type ScrollWatch } from "./page-scroll.js";
import { type Bitmap, type InputSink, type InputWants, type RichBlock, type SlotBox, type Stretch, type Surface } from "./backend.js";
import { type Fill, type Inset, type Filter } from "./value.js";
/** Is a surface moving a child now (the DOM renderer's fields ask, as its own moves are)? */
export declare const movingFocus: () => boolean;
export declare function touchCapable(): boolean;
export declare function noteGivenHeight(el: HTMLElement, v: number): void;
/** A view pinned at the window's end (setEndAnchor) is anchored there by the platform. */
export declare function setEndAnchor(el: HTMLElement, axis: "x" | "y", on: boolean): void;
export declare function anchorEnds(el: HTMLElement): void;
/** WHETHER A VIEW TAKES THE POINTER, for every view. It does when it has a sink (a handler, a link,
 *  a scroll axis), a cursor, or is a selectable region — the `in` class, whose pointer-events the
 *  sheet makes `var(--pe, auto)`, so an ancestor's `pointerEvents = "none"` (the variable) switches
 *  a whole subtree off and an `"auto"` below switches part of it back on. A sink with a path clip
 *  is CARVED instead: CSS-inert, its hits answered by the router (CARVED, above). */
export declare function pointerTarget(el: HTMLElement): void;
/** A view's path clip (null: none). clip-path clips native hit-testing along with the pixels, so the
 *  clipped-away part of an interactive box falls through — the same subtraction the canvas walk's
 *  isPointInPath makes (for a clipped sink, with the router's help: CARVED). */
export declare function setClipPath(el: HTMLElement, d: string | null): void;
/** Is a view-local point inside the view's clip: its path where it has one, else its box. */
export declare function insideClipOf(el: HTMLElement, lx: number, ly: number): boolean;
/** What a view says of the text in it. Selectable (see REGION): pointer-hittable and explicitly
 *  `text`, stamped. Not: `none`, the sheet's `ns`. Undefined: it says nothing, and inherits. A run of
 *  text inherits both parts, `user-select` and whether the pointer finds it (`--sel`), so it neither
 *  asks nor is told. */
export declare function setSelectableRegion(el: HTMLElement, on: boolean | undefined): void;
export declare function boxClip(el: HTMLElement, on: boolean): void;
export declare const boxClipped: (el: HTMLElement) => boolean;
/** The DOM renderer's own drawings (engine/dom-renderer.ts), when it is in use: its image cache of
 *  small drawings, and the drawings it holds (each a canvas of its own or a cached image; `bytes`, the
 *  canvases' backing stores — the images' are the cache's). */
type LookStats = {
    entries: number;
    bytes: number;
    budgetScale: number;
    shrinks: number;
    paints: number;
    rasterized: number;
};
type RendererDrawings = {
    cache: LookStats;
    drawings: number;
    canvasBytes: number;
};
export declare function provideLookStats(f: () => RendererDrawings): void;
export declare class DomBackend {
    readonly defersHidden = true;
    /** the renderer it is: the kernel-first core shows a program through its own DOM renderer where
     *  this backend is handed it (core/mount.ts) */
    readonly renderer = "dom";
    /** Fragment-href realization base (location.md §0.9). null (the default,
     *  top level) = this document's own page. "" = an EMBEDDED app: fragment
     *  refs realize no native anchor at all (they would target the HOST page's
     *  fragment; routing still follows in-app). A URL = an embedder that knows
     *  the child's true program address, restoring the native affordances. */
    linkBase: string | null;
    constructor();
    createSurface(): DomSurface;
    /** A surface over a view's own element (the DOM renderer's: engine/dom-renderer.ts). */
    adoptSurface(el: HTMLElement): DomSurface;
    attachRoot(host: HTMLElement, root: DomSurface): void;
}
export declare const partitioned: (el: HTMLElement) => boolean;
/** A child exempt from its parent's clip (`ignoreClip`): it stands on the outer element, between the
 *  clip boxes. Set after its insert: its parent is partitioned now, or again. */
export declare function setIgnoreClip(el: HTMLElement, on: boolean): void;
/** Put a partitioned view's children in this order (the renderer's `order`). */
export declare function orderPartition(parent: HTMLElement, els: readonly HTMLElement[]): void;
/** PLACE A CHILD under its parent's element, before `before` (null: last) — a move when it is there
 *  already. In a partitioned view the children are laid out in order around their clip boxes
 *  (layoutPartition); a pinned child of a pane stands in the order as its frame. A move of a subtree
 *  in the page relayouts it, which resets a native scroller's offset inside it (Chrome) and blurs a
 *  focused field: the offsets are put back and the focus kept, so a window raised from behind keeps
 *  its scrolled interior. */
export declare function placeChild(parent: HTMLElement, el: HTMLElement, before: HTMLElement | null): void;
/** Its writing direction ("ltr", "rtl", "auto"; anything else: inherited). */
export declare function setDirection(el: HTMLElement, d: string): void;
/** How it blends with what is behind it. The schema's camelCase token is CSS's hyphenated spelling
 *  (colorDodge → color-dodge). mix-blend-mode is the §4.1 ruling natively: the element blends as a
 *  unit (children included) against the backdrop within its nearest isolating ancestor — and the
 *  boundaries CSS would not make on its own (the app root, a scroller) isolate explicitly. */
export declare function setBlend(el: HTMLElement, mode: string): void;
/** What is behind it, filtered (frost): compositor-native. Its own radius or path clip bounds the
 *  sample; backdrop-filter isolates, as a frosted view is an offscreen group on the canvas too; the
 *  -webkit- twin carries Safari. `tint` is an SVG colour matrix the document registers once. */
export declare function setBackdrop(el: HTMLElement, spec: readonly Filter[] | null): void;
/** Its own paint, filtered. */
export declare function setFilter(el: HTMLElement, list: readonly Filter[] | null): void;
declare function noteMoved(el: HTMLElement): void;
export declare class DomSurface {
    readonly element: HTMLDivElement;
    /** package-private: the rich-text flow module (dom-rich.ts) owns these four —
     *  the flowing content element, the observer watching its height, and the two
     *  callbacks a flow reports through (`onRichSlots` is set per setRichContent;
     *  undefined for content with no inline views). */
    richEl: HTMLDivElement | null;
    richObserver: ResizeObserver | null;
    onRichResize: ((height: number) => void) | undefined;
    onRichSlots: ((boxes: Record<string, SlotBox>) => void) | undefined;
    /** package-private: a mask stencil's users read these (applyMask) */
    imgEl: Bitmap | null;
    /** package-private: a mask stencil reads these too (dom-effects imagePaintRect) */
    stretch: Stretch;
    alignX: string;
    alignY: string;
    setImageAlign(ax: string, ay: string): void;
    private fillV;
    /** `adopt`: a view's own element, already styled as one by the DOM renderer's sheet (`.dk`): the
     *  surface takes it over in place, so a view keeps one element for its life. */
    constructor(adopt?: HTMLDivElement);
    /** The view-model frame (setWidth/setHeight, verbatim) — the ROOT element
     *  may realize LARGER than it along a declared scroll axis (applyRootSize). */
    /** package-private: a mask stencil's bitmap reads its box (dom-effects.ts) */
    frameW: number;
    frameH: number;
    /** ROOT only, stamped by attachRoot: this app is an EMBEDDED island in a
     *  host page — its gesture default is `manipulation`, never the geometry
     *  read (refreshTouchAction). */
    embeddedRoot: boolean;
    /** The app's language (App.language), kept until the root knows whether it
     *  is the page or embedded in one (attachRoot). */
    private language;
    setLanguage(lang: string): void;
    /** A page's language is the <html> element's; an embedded app's, its own root's. */
    applyLanguage(): void;
    /** This surface is an app's root (attachRoot stamps it, with the
     *  `data-declare-app` mark other code reads off the DOM). */
    isRoot: boolean;
    /** Mark this surface as the app's root and realize it as one at once: a frame
     *  and a page extent that arrived before mount (an App whose size was known at
     *  build) are applied now, since nothing may change them afterwards. */
    becomeRoot(): void;
    /** The color a scrolling pane's browser-drawn scrollbar stands on — the pane's own fill, or what is
     *  painted behind it (view.ts syncScrollGround); null: nothing solid, and the page's scheme stands. */
    setScrollGround(f: number | null): void;
    /** The fill, as the view's features need it (the DOM renderer paints the box itself): a field's
     *  color scheme follows it, and a top-level root's fill is the page's own. */
    noteFill(f: Fill): void;
    /** The page-behind-the-app paint follows a LIVE fill: a top-level app whose fill is a constraint
     *  (the weather app's sky tone) re-tints Safari's own bands — the status area, the collapsed
     *  toolbar — which take their color from the page background. `theme-color` rides along: it is
     *  Apple's DESIGNED channel for the browser-chrome color, and where the background is only
     *  sampled-with-a-wash, the meta is honored as the chrome's own tone (and tracked live). Top-level
     *  roots only; an embedded island must not touch the shared page. */
    private paintPage;
    /** Whether its children are partitioned around clip boxes (PARTITIONED): its own overflow is then
     *  the boxes'. */
    private get clipBox();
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
    setPadding(inset: Inset): void;
    /** A padded scroller's range (backend.ts setContentExtent): the browser's
     *  scrollable overflow counts the end padding only for in-flow content, and
     *  every child here is absolutely placed, so the strut below carries the
     *  whole extent the view computed, insets included. */
    private extentStrut;
    setContentExtent(w: number | null, h: number | null): void;
    /** ROOT only (backend.ts): the App's reactive content extent. The page
     *  realization sizes the root ELEMENT to max(frame, extent) along each
     *  declared scroll axis — the box itself is the scroll range and the
     *  document scrolls it natively — and refreshes the gesture default. */
    setPageExtent(w: number, h: number): void;
    private extentW;
    private extentH;
    /** Realize the ROOT element's box: the model frame, stretched to the
     *  content extent along a declared scroll axis (the page realization —
     *  the element IS the scroll range; `overflow: clip` everywhere else keeps
     *  exact frame containment with no per-axis overflow pairs). The view
     *  MODEL's width/height are untouched — this is realization only. */
    private applyRootSize;
    /** The write half of scrollY/scrollX: drive the element's own native offset.
     *  The browser clamps to the scrollable range itself; the half-pixel guard
     *  breaks the mirror echo (scroll event → attribute → push → here). The
     *  offset is REMEMBERED whether or not the write lands, because a hidden
     *  element takes neither the write nor an honest read (setVisible). */
    scrollToY(v: number, glide?: {
        duration?: number;
        easing?: string;
    }): void;
    /** The wanted offset put back once the box can take it (a few frames at most: a box hidden for
     *  longer takes it when it is shown, reassertScroll). */
    private laterY;
    reassertScroll(): void;
    scrollToX(v: number, glide?: {
        duration?: number;
        easing?: string;
    }): void;
    /** A top-level App that scrolls the page is a document, and the page gives
     *  the platform's elastic feedback at its ends. One that declares
     *  `scrolls = none` is an application whose panes scroll and whose window
     *  does not, so the page never bounces: Safari otherwise rubber-bands a
     *  page that fits the window, moving the whole app under the pointer. */
    pageBounce(): void;
    /** The window a TOP-LEVEL app root scrolls through, or null for anything
     *  that owns a scroll box (a pane, an embedded root). */
    private pageScroller;
    /** What the scroll events of that window come from: the document, or the box that pans an embedded root. */
    private pageScrollTarget;
    scrollIntoView(align?: "start" | "nearest", smooth?: boolean, inset?: number): void;
    /** Rich text measures ASYNCHRONOUSLY here — the ResizeObserver in
     *  setRichContent reports the flowed height after layout (§12.1's measured
     *  mechanism). The reveal machinery holds anchored arrivals while any
     *  flow's measurement is outstanding (location.md §0.5.3). */
    get deferredRichMeasure(): boolean;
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
    linkBase: string | null;
    setScrollbar(on: boolean): void;
    /** `within` is the canvas path's concern; the flow scrolls its heading (dom-rich.ts). */
    revealRichAnchor(slug: string, _within: number, inset?: number): boolean;
    private scrollYOn;
    private scrollXOn;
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
    applyScrollStyle(): void;
    private scrollListener;
    private scrollReport;
    private scrollXReport;
    setScroll(on: boolean, onScroll: (y: number) => void, onScrolling?: (active: boolean) => void): void;
    private pullOff;
    setPull(onPull: ((d: number) => void) | null): void;
    private scrollWatch;
    private scrollingReport;
    private syncScrollWatch;
    /** Is the user's scroll of this scroller (or of the page, for the root)
     *  finger-driven right now? (scroll-anchor.ts holds corrections then.) */
    userScrollByTouch(): boolean;
    scrollbarHeld(): boolean;
    private wheelXListener;
    private scrollXListener;
    /** `scrollSnap`: the browser's own scroll snapping, its snap areas small
     *  markers at the resting points (the content's own boxes may not start there). */
    private snapMarkers;
    setScrollSnap(x: readonly number[] | null, y: readonly number[] | null): void;
    setScrollX(on: boolean, onScroll?: (x: number) => void, onScrolling?: (active: boolean) => void): void;
    get richInlineSlots(): boolean;
    get richBlocks(): boolean;
    richMetrics(): {
        firstBaseline: number | null;
        widest: number;
    };
    setRichWidth(width: number): number;
    setRichClamp(maxLines: number): number;
    setRichContent(blocks: RichBlock[], selectable: boolean, width: number, onResize: (height: number) => void, onLink: (href: string) => void, onSlots?: (boxes: Record<string, SlotBox>) => void, linkBase?: string | null): number;
    /** dom-backend's coalesced iOS selectable-region refresh, reached from the
     *  rich-flow module (its pending list is shared with the plain text leaves). */
    refreshSelectable(el: HTMLElement): void;
    setEmbed(id: string, view?: unknown): void;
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
    refreshTouchAction(): void;
    /** The touch-action refreshTouchAction last wrote (an element starts with none);
     *  null once a pane's own value replaced it, so the next refresh writes. */
    private touchActionWritten;
    /** The attributes the running scroll plan owns: the element's own writes
     *  for them stand aside while the plan's animation sets them. */
    private planOwns;
    private plan;
    private planName;
    /** The renderer that places this surface's view (engine/dom-renderer.ts): the view's pivot, and
     *  its place and opacity written again when what the plan owns changes. */
    planHost: {
        pivot(): {
            x: number;
            y: number;
        };
        replace(): void;
    } | null;
    /** What the running plan owns, for the renderer's writes to stand aside (null: nothing). */
    planOwned(): ReadonlySet<string> | null;
    private planOwnsTransform;
    /** Run a scroll plan as the platform scrolls: a CSS scroll-driven animation
     *  on the element's own `translate`, `scale`, `rotate` and `opacity`, which
     *  compose with everything else this surface writes. False where the browser
     *  can't (the runtime then draws from the program's values). */
    setScrollPlan(plan: import("./scroll-behavior.js").ScrollPlan | null): boolean;
    /** Write the plan's keyframes and timeline onto the element. */
    private restylePlan;
    /** Stand above its siblings (a view that ignores the scroll or stays): within
     *  its parent, so it keeps every ancestor's clip, opacity and movement. */
    setOnTop(on: boolean): void;
    /** `ignoreScroll` (backend.ts): this surface rides its nearest enclosing
     *  scroll FRAME. Realization by altitude, read off the element's ancestry:
     *  under the page regime (the app root), `position: fixed` — pinned to the
     *  viewport, contributing no document extent, exactly the platform's own
     *  meaning; under a pane, the element moves into the pane's STICKY FRAME
     *  (a zero-size in-flow `position: sticky` child of the scroller), which
     *  the compositor holds at the pane's frame origin — no per-frame JS, no
     *  lag. Idempotent; re-run when the root is stamped (attachRoot sweeps). */
    setIgnoreScroll(on: boolean): void;
    /** The virtual-extent strut (setVirtualExtent) — a zero-width, inert,
     *  invisible child whose height IS the scroll range's floor. */
    private strutEl;
    private strutH;
    setVirtualExtent(h: number | null): void;
    /** The strut spans the larger of a windowed list's logical extent and a
     *  padded scroller's content extent; with neither, it is gone. */
    private applyStrut;
    /** Where this element lived before travelWith moved it (null = at home). */
    private travelHomeEl;
    travelWith(host: Surface | null): void;
    isTraveling(): boolean;
    /** The field this view holds, when it holds one (editable-dom.ts). */
    /** Where a view's own content goes, in paint order (its Image bitmap, its drawing, its text, then
     *  its children): the node after the bitmap — a drawing's place (the DOM renderer's). An <img>
     *  arrives late, on load, so it goes in at the front rather than after the children (weather's
     *  topBar, whose bitmap covered its zip Text). */
    contentAfterImage(): ChildNode | null;
    setImage(image: Bitmap | null): void;
    setImageStretch(stretch: Stretch): void;
    /** Nine-slice (nine-slice.ts): the bitmap drawn by a layer the size of the box wearing it as a
     *  CSS border-image, cut at the insets, corners kept and the rest stretched — the browser's own
     *  nine-slice, which also shrinks every part alike in a box too small for two corners. The <img>
     *  stays, unseen, as what the layer and a tint's mask name. */
    private slice;
    private sliceEl;
    setImageSlice(slices: readonly [number, number, number, number] | null): void;
    /** `url(src) t r b l fill / tpx rpx bpx lpx`: the cut, and the parts drawn at their own size. */
    private sliceSpec;
    /** Tint (compositing.md §3.4): the bitmap becomes a MASK — its own pixels
     *  hide, and a color layer wearing `mask-image: url(src)` takes its exact
     *  geometry, so the result is the tint color shaped by the bitmap's alpha
     *  (template-image rendering). Bitmaps only — a <video> frame is not a
     *  CSS mask source, so a tinted video keeps its own pixels. */
    private tintColor;
    private tintEl;
    setImageTint(color: number | null): void;
    private applyTint;
    /** `100%` tracks the view box natively (a later resize costs no image
     *  bookkeeping); the un-stretched axis is pinned to the NATURAL dimension —
     *  CSS `auto` would preserve the intrinsic ratio and drag it along with the
     *  stretched axis, which is not what a single-axis stretch means (the
     *  canvas walk draws the un-stretched axis at natural size; found by
     *  weather's `fit=width` tab art). The element is always loaded
     *  when it crosses the seam, so the natural size is known. */
    private applyStretch;
    /** Its size as the renderer wrote it (the root realizes larger along a scroll axis, and its
     *  gesture default follows what the page can scroll). */
    noteSize(w: number | undefined, h: number | undefined): void;
    /** Its touch-action must be written again (a claim replaced the pane's). */
    touchStale(): void;
    /** The root's input router: its window listeners go with the program. */
    stopInput: (() => void) | null;
    destroy(within?: Surface): void;
}
/** Bring `element` into view in whatever scrolls around it (a view's scrollIntoView; the engine's
 *  DOM renderer's too): `inset` lands it short of the top as scroll-margin, which the platform
 *  honors; the scrolls it causes are marked the program's on every scroller it moves (unmarked, a
 *  smooth one's events read as the user's); and the inline axis follows `align` only when a scroller
 *  above actually scrolls x — a `scrolls = y` pane is `overflow-x: hidden`, still a scroll container
 *  the platform would shift (the scroll model: a y-scroller's x is never the platform's to move). */
export declare function revealElement(element: HTMLElement, align?: "start" | "nearest", smooth?: boolean, inset?: number): void;
/** What DomSurface's own setters do beyond their style write, for a view realized as a bare
 *  element, with no surface object (core/dom-renderer.ts). */
export declare const bare: {
    /** it moved: a box that moves every frame gets a layer (noteMoved) */
    moved: typeof noteMoved;
    /** it is shown again: layers it covers give theirs up, and panes in it take their offsets */
    shown(el: HTMLElement): void;
    /** its input: asked for when the router first meets it (null: none) */
    input(el: HTMLElement, resolve: ((el: HTMLElement) => {
        sink: InputSink;
        wants: InputWants;
    } | null) | null): void;
    /** its input given at once, with the claims its handlers make of the platform (a surface's
     *  touch-action is its own: the root's default, a pane's axes) */
    claim(el: HTMLElement, sink: InputSink | null, wants?: InputWants): void;
    /** its input, now (it was a bare element's, and is a surface's) */
    resolve(el: HTMLElement): {
        sink: InputSink;
        wants: InputWants;
    } | null;
};
