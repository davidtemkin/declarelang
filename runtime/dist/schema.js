/** For the refusal above: the concrete members an abstract base's would-be
 *  subclass should extend instead. */
/** The built-in color attributes, by name: a name means one thing on every
 *  class (a program cannot redeclare `fill` as a string). Pinned against the
 *  schemas' color and fill attributes by test/color-strings.test.mjs. */
export const ABSTRACT_CONCRETE = {
    Media: "Video, Audio",
    Stream: "EventStream, Socket",
    DeviceStorage: "LocalStorage",
    Island: "DOMIsland, AppIsland",
    RichText: "Markdown, HTMLText",
};
/** The schemas NO runtime class implements — the abstract family bases. They
 *  are in SCHEMAS so the reference documents each once and its concrete
 *  members inherit checkably, but nothing constructs one: not as a tag, and
 *  not as a class's base (`class X extends Stream` is refused, naming the
 *  concrete members). Every other schema is a base a program class may
 *  extend. A test pins this set against the registry (SCHEMAS − REGISTRY_NAMES),
 *  so it cannot drift when a class joins either table. */
export const ABSTRACT_SCHEMAS = new Set(["Media", "Stream", "Island", "RichText", "DeviceStorage"]);
// Class schemas — the typed-attribute declarations of the built-in
// classes, shared by the checker (check.ts) and the runtime bridge
// (instantiate.ts). A schema is pure data: the class's name, its base
// schema, and its *own* attributes' types drawn from the value vocabulary
// (value.ts). Inheritance is a chain walk — exactly the shape a user-defined
// `class X extends Y` plugs into at R6, with no new mechanism.
//
// Deliberately independent of the runtime classes (view.ts): the compiler
// front-end (APPROACH §5) reuses check — and therefore these schemas — with
// no runtime import. instantiate.ts keeps the twin tag → class table.
import { enumType, numericEnumType, FONT_WEIGHT_TYPE, RESOURCE_PATH } from "./value.js";
import { ROLES, LIVE, SORTS, CURRENT } from "./a11y-vocab.js";
import { PURPOSE_NAMES } from "./purpose.js";
// The weight vocabulary: the nine CSS keywords (aliases for the hundreds) plus
// `normal`/`bold`, OR any number 1–1000 — OpenType's usWeightClass line, which a
// variable font's `wght` axis covers continuously (`fontWeight = 350`). Shared by
// View's `fontWeight`/`headingWeight`; a `FontFace` weight follows the same rule
// (font.ts) and adds `range(lo, hi)` for a variable file.
const FONT_WEIGHT = FONT_WEIGHT_TYPE;
// View's literal attributes (the language reference's View header, §6):
// Length for the geometry — px, or a percent awaiting R4's resolution —
// plain number/boolean for the rest. `clip` (R3) is the first Shape-typed
// attribute: any view can clip its subtree to a declarative shape —
// pay-per-use, no special clipping class (the rendering model's ruling). It
// ALSO accepts the boolean box-clip (tabslider-gaps.md gap 1): `clip = true`
// clips the subtree to the view's own box (0,0,width,height), reactively on
// width/height; `false`/unset = no clip. Both forms ride the one slot — the
// runtime branches on the value's type (view.ts).
//
// Decoration lives on View (ruled — the box ontology): a View IS a colored
// box with a corner radius (default 0, square), an optional inside border,
// and an optional drop shadow. `fill: Fill` subsumes the retired
// backgroundColor (ruled: Fill = Color | Gradient, the solid case by
// coercion); cornerRadius shapes the PAINTED box only — clipping stays the
// explicit `clip` (the recorded lean).
// Node is the root of the whole tree — the plain atom every other kind of
// member descends from at RUNTIME (`class View extends Node`, and likewise
// Layout / Dataset / Animator / AnimatorGroup / Time / State / the Sources).
// Declared first so those schemas can name it as their base: the chain the
// runtime has always had, finally recorded here too (2026-07-28) — before
// this, every one of them was a schema ROOT and Node's members were
// unreachable through any of them.
const NodeSchema = {
    name: "Node",
    base: null,
    attrs: {
        // THE CHANGE EVENT: `trackChanges` names this node's own reactive values —
        // attributes it declares, facts it carries, attributes bound to data — and
        // the node fires `change` at the close of any settle in which one of them
        // changed (reactive.ts). Nothing else is tracked, so a node that names
        // nothing costs nothing.
        trackChanges: { kind: "array", of: "string" },
        // the data cursor (language §9: "`datapath = …` sets the cursor;
        // descendants read relative to it") — on every node, so a model class can
        // stand on a record. Written as a `:path` (relative to the inherited
        // cursor — `:arr[]` replicates a VIEW element), a `{ }` expression yielding
        // a place in a dataset, or null.
        datapath: { kind: "cursor" },
    },
    // the faceless lifecycle: a plain Node fires `init` when its tree stands
    // (instantiate.ts initNodeTree) — Node.md promised it; the walk and this
    // declaration caught up 2026-08-20. `change`: a watched value changed.
    events: ["init", "change"],
};
const ViewSchema = {
    name: "View",
    base: NodeSchema,
    attrs: {
        theme: { kind: "class", of: "Theme" },
        x: { kind: "length" },
        y: { kind: "length" },
        width: { kind: "length" },
        height: { kind: "length" },
        fill: { kind: "fill" },
        // THE CONTENT BOX (view.ts `padding`). An Inset: one number insets all four
        // sides, four are [top, right, bottom, left] clockwise from the top (CSS's
        // box-edge order). The same one-value-or-four shape as cornerRadius — hence
        // the same kind, which is what carries the bare four-item list through the
        // checker and instantiate. Every child's x/y is measured from inside it;
        // paint is not (the box a fill covers is the view's own).
        padding: { kind: "inset" },
        cornerRadius: { kind: "radius" },
        // pointer-interaction intrinsics (interaction.ts) — read-only (readOnly below):
        // on the live hit chain (hovered) / on the chain captured at pointer-down (pressed)
        hovered: { kind: "boolean" },
        // holds keyboard focus — the focus service maintains it (Focus.focus moves it)
        focused: { kind: "boolean" },
        // focus is on this view or anything inside it
        containsFocus: { kind: "boolean" },
        pressed: { kind: "boolean" },
        // Is this view ON SCREEN — in the viewport, not scrolled away, not in a
        // hidden subtree? COARSE by design: it flips at threshold crossings, so a
        // binding re-derives only when the answer changes — the cheap gate for
        // ambient work (`running = { classroot.onScreen && app.pageVisible }`).
        // Fed lazily at the first read (a program that never reads it pays
        // nothing): by the backend where it has page context (DOM:
        // IntersectionObserver, viewport-rooted, so it answers for an embedded
        // app's box on a foreign page too), by the runtime's own ancestor walk
        // everywhere else. Read-only. For exact geometry, `rootBounds()`.
        onScreen: { kind: "boolean" },
        // What of me is visible, in MY coordinates — {x, y, width, height}, all
        // zeros when nothing shows. AT-REST delivery: updates when motion settles
        // and scrolling quiets, never per frame of a glide — a tile/rung decision
        // wants the flight's end. Margins are the author's arithmetic on the
        // truth, not a platform knob. Read-only.
        visibleRect: { kind: "object" },
        // where it is, live, in the app's coordinates ({ x, y, width, height }): a
        // flight or an effect of the program's own reads it (view.ts $armRootRect)
        rootRect: { kind: "object" },
        // views with the same key show one thing: one coming or going through its
        // enter or exit animation flies from where the other is (match.ts)
        matchKey: { kind: "string" },
        matchCopy: { kind: "boolean" },
        // The composed scale from my units to DEVICE pixels (ancestor scales ×
        // devicePixelRatio) — the raster-rung fact: pyramids pick tiers from it,
        // drawn views their backing density. Exact under Declare's own transforms
        // (a similarity — rotation does not participate); under a non-similar
        // host transform, the largest axis ratio (the rasterization convention).
        // Same at-rest delivery as visibleRect. Read-only.
        apparentScale: { kind: "number" },
        stroke: { kind: "stroke" },
        shadow: { kind: "shadow" },
        visible: { kind: "boolean" },
        // The two parent-regime OPT-OUTS, declared on the child (one family):
        // `ignoreLayout` — this child is not arranged by the parent's layout (a
        // decoration/overlay owns its own position, both axes); `ignoreClip` —
        // this child is not cut by the parent's clip (paint AND hit — frame
        // chrome that straddles the frame: a window's resize halo, a badge
        // poking out of a clipped card), and it does not count toward the
        // parent's auto-extent (frame geometry derives FROM the parent's bounds
        // and cannot also define them — the percent-slot rule's sibling). An
        // ancestor's clip above the parent still applies.
        ignoreLayout: { kind: "boolean" },
        // `flexes` — the child takes a share of the room its parent's layout
        // leaves along the flow (the layout sizes it there; across, it is aligned
        // like any child): true, or a number that weights the share. A Spacer is
        // an empty view that flexes. `shrinks` — it keeps its content's size and
        // gives some up when the run is too long. The four ranges bound any size
        // a layout gives the child (0 = no limit).
        flexes: { kind: "flex" },
        shrinks: { kind: "boolean" },
        minWidth: { kind: "number" },
        maxWidth: { kind: "number" },
        minHeight: { kind: "number" },
        maxHeight: { kind: "number" },
        ignoreClip: { kind: "boolean" },
        // …and `ignoreScroll` — the third member (ruled 2026-07-29): the scroll
        // carries everyone but me. The child rides its nearest enclosing scroll
        // FRAME — the window when the page is the regime, the pane's frame inside
        // a `scrolls` view — and contributes nothing to the scroll range. Fixed
        // headers, pinned toolbars, and the overlay LAYER that stages parked
        // furniture (a sheet waiting beyond the frame's edge) are all this one
        // attribute.
        ignoreScroll: { kind: "boolean" },
        // What the view does while its pane scrolls (scroll-behavior.ts): follows
        // (the default), ignores, Scroll.stays(edge), or Scroll.changes([...]).
        scrollBehavior: { kind: "scroll" },
        // What the view holds — its children and members, at any depth, and its own rules but `visible`
        // — is built the first time it is shown (it and every view above it visible), in that frame,
        // and kept from then on. Until then nothing in it runs and it measures empty (0 × 0). Nothing
        // outside it may name what it holds (DECLARE2011); a call of one of its methods builds it
        // first. A word, not a formula (DECLARE2010). A headless run and static extraction build
        // everything, so a crawler reads all of it.
        buildWhenShown: { kind: "boolean" },
        opacity: { kind: "number" },
        // Uniform scale transform: the view's subtree renders scaled about the
        // pivot point (pivotX/pivotY, in the view's own coordinates; default the
        // top-left corner). Animate it with a Spring for zoom effects; 1 = no
        // transform. ONE GEOMETRY, every reader (the 2026-08-13 ruling,
        // superseding the earlier paint-only stance): paint, hit-testing,
        // rootOrigin/inspect, the parent's auto-size, and layouts all compose the
        // same transform — a scale = 0.5 child occupies half its slot (bounds(),
        // the transformed footprint, is what layout packs and auto-extent
        // measures), where CSS makes transform paint-only and lets the two
        // disagree. The view's OWN width/height stay local (its children's
        // world is untouched); the parent sees the footprint. All backends
        // realize the paint (DOM CSS transform, canvas ctx.scale, mac).
        scale: { kind: "number" },
        minScale: { kind: "number", nullable: true },
        maxScale: { kind: "number", nullable: true },
        pivotX: { kind: "number" },
        pivotY: { kind: "number" },
        // Where the view's center is, in its own coordinates — what `center` and a
        // layout's `align = center` put on the middle. Unset: the box's middle.
        centerX: { kind: "number" },
        centerY: { kind: "number" },
        // Rotation in DEGREES, clockwise, about the same pivot scale uses — the
        // same one-geometry rule: paint, hit-testing (inverse transform,
        // interaction.ts), rootOrigin/inspect, auto-size and layouts all agree,
        // with the footprint the rotated frame's AABB (bounds()), so a rotated
        // card reserves the box it visibly covers. Composes with scale in one
        // documented order: scale, then rotate, about the shared pivot (for
        // uniform scale the two commute; the order is stated so nobody has to
        // prove that). 0 = unrotated.
        rotation: { kind: "number" },
        // The 2D affine completion of the transform (graphics-pass.md §5): a
        // per-axis scale (`scale` stays the uniform shorthand, multiplied in) and
        // a skew in degrees — one matrix, M = T(pivot)·R·K·S·T(−pivot), that
        // paint, the hit walk's inverse, rootTransform and the footprint all
        // share (runtime/src/affine.ts). 1/1/0/0 = the similarity of before.
        scaleX: { kind: "number" },
        scaleY: { kind: "number" },
        skewX: { kind: "number" },
        skewY: { kind: "number" },
        // The third dimension (graphics-pass.md §6): rotations about the X and Y
        // axes in degrees and a push along Z, about the same pivot, seen through
        // the PARENT's `perspective` (the eye's distance in px; 0 = orthographic,
        // CSS's model). `backface = hidden` hides the view when its back shows.
        // The hit walk unprojects (projective.ts), so hovered/pressed/viewAt
        // still name the view where it is drawn.
        rotateX: { kind: "number" },
        rotateY: { kind: "number" },
        translateZ: { kind: "number" },
        perspective: { kind: "number" },
        backface: enumType("Backface", "visible", "hidden"),
        // How this view COMPOSITES against what has already painted beneath it
        // within the nearest isolating ancestor (compositing.md §4.1: the App
        // root, a group-opacity subtree, a scroller's content group, an island
        // boundary — plain containers are transparent to blending, so a multiply
        // chip inside three nested layout Views blends against the card under
        // them). Declaration order — the language's own z-order — is also the
        // blending order. A blending view lands as a UNIT, children included;
        // compositing is paint, never input. Tokens are camelCase (`colorDodge`),
        // the W3C mode set every renderer carries natively.
        blendMode: enumType("BlendMode", "normal", "multiply", "screen", "overlay", "darken", "lighten", "colorDodge", "colorBurn", "hardLight", "softLight", "difference", "exclusion", "hue", "saturation", "color", "luminosity", "plusLighter"),
        // How what is painted INSIDE this view — its images and drawings, and
        // its descendants' — looks when shown larger or smaller: `smooth` blends
        // neighbouring pixels; `pixelated` shows every pixel as a solid block (one
        // to each unit of the view), so pixel art stays sharp under any scale
        // above it. The whole subtree follows, as it follows a transform. Paint
        // only, never input.
        imageRendering: enumType("ImageRendering", "smooth", "pixelated"),
        // The frost (compositing.md §3.2): sample what has already painted
        // beneath this view's own painted shape — box, cornerRadius, or shape
        // clip, over-scanned by the blur radius so edges do not bleed dry —
        // filter it (`frost(radius, saturation?)`), and paint the view's own
        // `fill` OVER the result: the platform-material shape. Samples within
        // the same isolating ancestor blending sees (§4.2); re-samples as
        // content moves beneath — that is the point of frost. null = none.
        backdrop: { kind: "filter" },
        // The view's own paint, filtered as a GROUP (graphics-pass.md §1): the
        // clipped subtree — children included — passes through the list (blur,
        // brightness, contrast, saturate, grayscale, invert, sepia, hueRotate,
        // tint, shadow-of-alpha) before opacity and blendMode land. Lengths are view
        // units and scale with the view's transform; the output may bleed past
        // the box (a blur's 3σ, a shadow's reach) and layout ignores the bleed. A
        // filtered view isolates (§4.1). Paint only, never input. null = none.
        visualFilter: { kind: "filter" },
        // A soft alpha MASK (graphics-pass.md §2), applied after clip, before
        // opacity: a gradient's alpha over the box, or a stencil View's painted
        // alpha placed by its own x/y inside the box (a `visible = false` child
        // is the idiom). A masked view isolates (§4.1). Paint only. null = none.
        mask: { kind: "mask" },
        clip: { kind: "shape" },
        // Scroll: which AXES of interior overflow this view scrolls (ruled
        // 2026-07-29, the axis-enum form — the Stretch shape): `none` (the View
        // default — overflow is out of frame), `y`, `x`, or `both`. A scrolling
        // view clips to its box; overflow along a declared axis becomes its scroll
        // range (live `scrollY`/`scrollX`), overflow along any other axis is
        // simply gone. Chrome stays fixed for free by being a SIBLING of the
        // scroller — or a child that declares `ignoreScroll`. Both backends
        // realize scrolling natively (DOM `overflow`; canvas clip+translate+wheel).
        scrolls: enumType("Scrolls", "none", "y", "x", "both"),
        // where a scroll comes to rest: anywhere, at whole pages, or at a child's start
        // edge — the browser's own snapping on the web, the coast's on the canvas
        scrollSnap: enumType("ScrollSnap", "none", "page", "children", "centers"),
        // which devices' pinch onPinch takes: two fingers on a touch screen, a
        // trackpad's pinch, or both; one not taken is the browser's page zoom
        pinchDevices: enumType("PinchDevices", "all", "touch", "trackpad"),
        // A scrolling view that draws no scrollbars, on either axis (default false): it still
        // scrolls by finger, wheel and trackpad — a sideways row of chips or
        // cards, as phone apps show them. An opt-out, like ignoreScroll.
        hideScrollbars: { kind: "boolean" },
        // The axis a declared drag CLAIMS (D8 RULED; claim-surface.md): `both`
        // (default — the whole single-finger gesture, today's semantics) or
        // `x`/`y`, scoping the claim to one axis so the cross axis stays the
        // enclosing scroll regime's. The forcing cases: a grid column's header
        // drag and edge-resize on touch.
        claim: enumType("ClaimAxis", "both", "x", "y"),
        // the tooltip text — planes.md tier 1; "" (the default) = no tip
        tooltipLabel: { kind: "string" },
        // A class names one of its own children; the children its subclasses and
        // use sites write go there (instantiate.ts DEFAULT PLACEMENT).
        defaultPlacement: { kind: "slotref" },
        scrollY: { kind: "number" },
        scrollX: { kind: "number" },
        // A DECLARED STARTING OFFSET — applied once at first layout, then the
        // facts own the position. (Replaces the old `scrollY = 120` assignment,
        // which made a platform fact look like a slot the program controls.)
        scrollStartY: { kind: "number" },
        scrollStartX: { kind: "number" },
        // THE USER'S SCROLL is under way on this scroller — from its first
        // movement until the hand has let go and any momentum has come to rest —
        // the platform's own report (DOM scroll/scrollend, the host's gesture
        // phases). A glide the program asked for is not the user's scroll.
        // Read-only, like the offsets: the arbitration fact.
        userScrolling: { kind: "boolean" },
        pullY: { kind: "number" },
        // The view is leaving, held by its exit animation (exit.ts): its animations'
        // targets read it ({ exiting ? 0 : 1 }).
        exiting: { kind: "boolean" },
        // Its own animations (members, by name) that it enters and exits with: the
        // first play from their start when it arrives; it stays, inert, until the
        // second are at rest when the program removes it (exit.ts)
        enterAnimation: { kind: "memberrefs" },
        exitAnimation: { kind: "memberrefs" },
        // How this scroller keeps the reader's place as content changes size
        // (scroll-anchor.ts): `content` keeps the view at the top edge still,
        // `end` stays at the end while there, `none` does nothing.
        scrollAnchor: enumType("ScrollAnchor", "content", "end", "none"),
        // The text face and rich-text structure values
        // (textColor/fontSize/fontFamily/fontWeight/letterSpacing/iconSize/theme and
        // the heading/link/code/richTextLayout family) are provided values, not View
        // slots (docs/system-design/style.md): a container draws no glyphs, so they
        // live with the text leaves (Text, RichText, TextInput, Icon) as
        // `= provided("name", default)` reads. Setting one on a container cascades —
        // the container PROVIDES it, resolved by the reader's provided().
        // The pointer cursor while over this view — resize affordances, drag
        // handles. CSS's set of cursors, every platform maps from, in camelCase
        // (ewResize, colResize, grab); inherit (the default), the view above's. Meaningful on views
        // that take input (the sink is the hit target on both backends).
        cursor: enumType("Cursor", "inherit", "auto", "default", "none", "pointer", "text", "verticalText", "move", "grab", "grabbing", "notAllowed", "noDrop", "help", "wait", "progress", "crosshair", "cell", "copy", "alias", "contextMenu", "zoomIn", "zoomOut", "allScroll", "colResize", "rowResize", "nResize", "eResize", "sResize", "wResize", "neResize", "nwResize", "seResize", "swResize", "ewResize", "nsResize", "neswResize", "nwseResize"),
        // Whether this view (and its subtree) takes pointer events at all: auto, or
        // none. A view that is pure decoration over live content — a highlight
        // rectangle, a full-viewport chrome overlay — says none so presses reach what
        // is beneath it. Unset, the view above's.
        pointerEvents: enumType("PointerEvents", "auto", "none"),
        // The direction its text runs: leftToRight, rightToLeft, or auto (from its first
        // strong letter). Provided: unset, a view takes the nearest one set above it, and
        // with none set, the direction of the App's language. Read it with @direction.
        // A right-to-left paragraph is laid out from the right — its line starts
        // there unless textAlign says otherwise — and a field types from the right.
        direction: enumType("TextDirection", "leftToRight", "rightToLeft", "auto"),
        // R7: how the view arranges its children — a class-typed slot
        // (language §5: "a reactive Layout attribute you set on the view",
        // Appendix A: "Layout is an attribute, not a child"), written as the
        // member `layout: SimpleLayout [ … ]`, or `layout = null` for none.
        layout: { kind: "class", of: "Layout" },
        // Where the view PAINTS, when that is not where it is declared (planes.md
        // §3.1): a view reference, null (the default) = its parent. Its x/y are in
        // that view's frame, it is hit there, and its declared parent's layout and
        // auto-size leave it out.
        paintsIn: { kind: "class", of: "View" },
        // What a press, and a scroll, aimed past this view do while it is shown
        // (planes.md §8.1) — `none` (the default) for every ordinary view; an
        // overlay sets them. The router walks the open overlays top first.
        outsidePress: enumType("OutsidePress", "none", "dismiss", "dismissAndDeliver", "toggle", "block", "ignore"),
        scrollBelow: enumType("ScrollBelow", "none", "block", "allow", "dismiss"),
        // Keyboard focus (docs/system-design/planes.md §13): `focusable` = a tab stop
        // (`true`), or `quiet` — held only where the program puts focus, never a stop;
        // `focusScope` = what Tab does at this view's edge — `stop` (one stop, arrows
        // inside), `capture` (Tab walks in and through), `region` (one stop from
        // outside, Tab wraps inside), `modal` (Tab wraps, never leaves). Traversal order
        // is the view tree (no numeric tabindex), customized by `tabOrder()`.
        focusable: { kind: "enum", name: "Focusable", tokens: ["quiet"], boolean: true },
        // where focus goes when the view that had it, inside this one, goes away
        // (focus-place.md) — on an overlay, as it closes
        restoresFocusTo: { kind: "class", of: "View" },
        focusScope: enumType("FocusScope", "none", "stop", "capture", "region", "modal"),
        // The view's key bindings (key-bindings.md): records `{ key, command, … }` a
        // key walking from the focused view outward reads here. Every class layer's
        // table is read, nearest first — declaring it adds a layer, never replaces one.
        keyBindings: { kind: "array" },
        // This view's `onKeyDown` means every key (a game, a terminal): it hands
        // nothing on to `super`, and says so — the missing-super check stands down.
        takesAllKeys: { kind: "boolean" },
        // Accessibility (docs/system-design/accessibility.md §3): what the view IS to
        // assistive technology. `accessibilityRole` is a token from a closed
        // vocabulary, fixed for the view's life, and a CONTRACT the compiler checks
        // (a11y-roles.ts): a slider must set its value, min and max and have its
        // increment and decrement methods, whatever class it is. `accessibilityLabel`
        // is the accessible name (not the visible `label` a control shows),
        // `accessibilityHint` a longer description, `accessibilityLive` whether
        // changes are announced. The rest are what roles read, unset (null) until a
        // class binds them. None costs anything on a view that leaves it unset.
        ...((typeof __DECLARE_ACCESSIBILITY__ === "undefined" || __DECLARE_ACCESSIBILITY__) ? {
            accessibilityRole: enumType("AccessibilityRole", ...ROLES),
            accessibilityLabel: { kind: "string" },
            accessibilityHint: { kind: "string" },
            // seen but not read: decoration the words around it already say
            accessibilityHidden: { kind: "boolean" },
            // what is wrong with this field's value, said with it ("" when nothing is);
            // and whether a value is needed — a field passes its own `error` on
            accessibilityError: { kind: "string" },
            accessibilityRequired: { kind: "boolean" },
            accessibilityLive: enumType("AccessibilityLive", ...LIVE),
            accessibilityValue: { kind: "number", nullable: true },
            accessibilityMin: { kind: "number", nullable: true },
            accessibilityMax: { kind: "number", nullable: true },
            accessibilityStep: { kind: "number", nullable: true },
            accessibilityValueText: { kind: "string" },
            accessibilityChecked: { kind: "boolean", nullable: true },
            accessibilityPressed: { kind: "boolean", nullable: true },
            accessibilitySelected: { kind: "boolean", nullable: true },
            // the item inside this composite the keyboard is on, while focus stays on it
            accessibilityActiveItem: { kind: "class", of: "View" },
            // which way the column a header heads is sorted
            accessibilitySort: enumType("AccessibilitySort", ...SORTS),
            // this view is where the person is, among its kind: the page, the step, the day
            accessibilityCurrent: enumType("AccessibilityCurrent", ...CURRENT),
            // whether more than one item of this list, grid or tree can be selected at once
            accessibilityMultiselectable: { kind: "boolean" },
            accessibilityLevel: { kind: "number", nullable: true },
            accessibilityExpanded: { kind: "boolean", nullable: true },
            accessibilityPosInSet: { kind: "number", nullable: true },
            accessibilitySetSize: { kind: "number", nullable: true },
        } : {}),
        // Anchor name (location.md §6): give a view a name and a fragment `@name`
        // brings it into view. This is the "named view" half of the reveal namespace
        // (heading slugs are the other); resolution is views-before-slugs, preorder,
        // `-2` on duplicates. "" (the default) = not an anchor. A plain string the
        // reveal walk reads after settle — no rendering effect.
        anchor: { kind: "string" },
        // The linking triple (location.md §0). `link`: this view IS a link to the
        // reference — "#name" in-app, a URL out; "" = not a link (no interest, no
        // focus stop, nothing for the crawl); any view can carry it, and interest
        // derives from it the way it does from a declared handler. `replace`:
        // following this link overwrites the current history entry instead of
        // pushing — fine-grained movement WITHIN a place (a deck's arrows).
        // `shows`: this view manifests the named location — visibility derives
        // from it (the location's destination part equals the name), and the name
        // joins the program's link registry; literal, App-tree only (check.ts).
        link: RESOURCE_PATH,
        replace: { kind: "boolean" },
        shows: { kind: "string" },
        // Read-only intrinsics — the auto-extent computation (view.ts), surfaced:
        // the bounding-box extent of this view's visible children on each axis. A
        // constraint may READ them to clamp a size (`height = { Math.min(
        // contentHeight, 480) }`); they are never set (see readOnly below — the
        // runtime backs them with getters, not stored slots).
        contentWidth: { kind: "length" },
        childViews: { kind: "array" },
        virtualized: { kind: "boolean" },
        // A replicated view's index in the array it presents (-1 on a view no
        // replication made) — a fact the replicator keeps, never set.
        rowIndex: { kind: "number" },
        firstVisibleRow: { kind: "number" },
        lastVisibleRow: { kind: "number" },
        // Replication metadata, declared on the replicated child and consumed by
        // the Replicator (stripped from the template — not a live slot on the
        // instance). It is in the schema so it DOCUMENTS ITSELF (the reference is
        // generated from these tables) and so a `{ }` body has a declared type to
        // check against; check.ts gates it to a replication template.
        //
        // `identityKey = :field` names the record field a replicated instance
        // follows (default: the record's `id`). It was spelled `key` until the
        // 2026-11 naming ruling, which kept it out of this table — a View
        // attribute takes its name out of every author's reach, and `key` is a
        // word apps need for their own data (a shortcut's key, a record's key).
        // `identityKey` is a name no app wants for anything else, so it is here
        // like its siblings, documented by the reference.
        identityKey: { kind: "string" },
        virtualize: { kind: "boolean" },
        // `classFor = { … }` picks the class an element is built as: each record's on
        // a replicated child, or one child's from a value. The written class is the
        // base, and the body names it or a subclass (compile.ts lowers and checks the
        // class names it reads; replicate.ts builds it).
        classFor: { kind: "string" },
        contentHeight: { kind: "length" },
    },
    // `scrollX`, `scrollY` and `userScrolling` are PLATFORM FACTS (platform-
    // authorship.md; ruled 2026-09-10): the scroll process — a native scroller,
    // or the runtime provider — owns the offset and reports it; the program
    // reads the fact and REQUESTS movement with the verbs (`scrollTo(y)`,
    // `scrollToX(x)`, `scrollBy`, `reveal`, each with an optional glide). A
    // declared starting offset is `scrollStartY`/`scrollStartX`, applied once.
    // Nothing writes the facts — not an assignment, not an Animator (an animator
    // drives a slot; a fact is not one — the checker refuses both, naming the
    // verb). This is what makes "who scrolls" invisible to a program.
    // the overlay router's side of Floating's pressPolicy / scrollPolicy
    internal: ["outsidePress", "scrollBelow"],
    readOnly: ["contentWidth", "contentHeight", "childViews", "virtualized", "rowIndex", "firstVisibleRow", "lastVisibleRow", "hovered", "pressed", "focused", "containsFocus", "onScreen", "visibleRect", "apparentScale", "scrollX", "scrollY", "userScrolling", "pullY", "exiting", "rootRect"],
    // R5: the pointer trio (click = press and release on the same view — the
    // shared router's rule, input.ts) plus the construction-complete lifecycle
    // event `init` (Appendix A's onInit). Hover (pointerOver/Out) waits for its
    // consuming rung — it needs retained enter/leave tracking, not just a
    // per-event hit test.
    // The pointer events come in two layers (input.ts): the RAW facts —
    // pointerDown/Move/Up, the multi-finger `touch*` family, and `wheel` (the
    // wheel stream, trackpad pinch included) — report what the pointer
    // physically did, immediately; the RESOLVED ones — click, doubleClick,
    // hold — report what the user MEANT, after the router has watched the whole
    // gesture. Activate on the resolved layer, manipulate on the raw one.
    // Declaring a raw-family handler is also a gesture CLAIM (backend.ts
    // InputWants): it takes from the browser exactly what that handler needs
    // to fire, nothing more.
    events: ["click", "doubleClick", "hold", "pointerDown", "pointerUp", "pointerMove", "pointerOver", "pointerOut",
        "dragStart", "drag", "dragEnd",
        "touchStart", "touchMove", "touchEnd", "touchCancel", "wheel",
        "pinchStart", "pinch", "pinchEnd",
        "retire", "contextMenu", "focus", "blur", "outsidePress", "keyDown", "keyUp",
        // files dragged over the view, leaving it, dropped on it (files.ts)
        "filesOver", "filesOut", "filesDrop",
        // ⌘C, ⌘X, ⌘V at the focused view or its nearest ancestor that declares one (clipboard.ts)
        "clipboardCopy", "clipboardCut", "clipboardPaste"],
    // (`init` is INHERITED from Node now — the faceless tier's lifecycle,
    // 2026-08-20; re-listing it here doubled it in the handlers-it-knows error)
};
// App is the root View plus the app's reactive environment. `hostWidth`/
// `hostHeight` are its enclosing extent — the window at top level, the container
// element when embedded — READ-ONLY intrinsics (see readOnly below) that the
// App's own width/height DEFAULT to (view.ts bindExtent), so a plain app fills
// its host and an aspect-locked one reads them. The rest is the free environment
// a full-window app reads — the page scroll offset (reveal/parallax/appearing
// chrome) and the free pointer (cursor effects, hover-at-a-distance). All are
// plain reactive attributes fed from window/container listeners at mount
// (index.ts); read the App from any depth via the `app` noun (`app.scrollY`).
const AppSchema = {
    name: "App",
    base: ViewSchema,
    // an App's theme by default: Declare's own look
    defaultInstances: { theme: "SanFrancisco" },
    attrs: {
        hostWidth: { kind: "number" },
        hostHeight: { kind: "number" },
        scrollY: { kind: "number" },
        pointerX: { kind: "number" },
        pointerY: { kind: "number" },
        pointerDown: { kind: "boolean" },
        pointerHovering: { kind: "boolean" },
        pointerOverText: { kind: "boolean" },
        // the focus facts: the view that holds focus in this program, the focused
        // control's live outline (what a focus ring follows), and the tooltip a view
        // asks for now — each null when there is none
        focusedView: { kind: "view" },
        focusGeometry: { kind: "record", name: "FocusGeometry", data: true },
        tooltipRequest: { kind: "record", name: "TooltipEvent", data: true },
        // the OS color-scheme, `prefers-color-scheme: dark` — the runtime feeds it and
        // keeps it live as the system theme flips, so an app themes off `app.systemDark`.
        systemDark: { kind: "boolean" },
        // the person's preferred languages, most preferred first — from the browser or the OS, live.
        // Only the app knows which translations it has, so it chooses its `language` from these, as
        // it chooses its theme's appearance from `systemDark`.
        systemLanguages: { kind: "array", of: "string" },
        // whether the window has the person's attention (frontmost and focused): a look that dims its
        // window controls or its title bar in the background draws from it
        windowActive: { kind: "boolean" },
        // the person's accessibility preferences, fed live by the host — reduceMotion
        // (prefers-reduced-motion), increaseContrast (prefers-contrast: more),
        // reduceTransparency (prefers-reduced-transparency), textScale; read below
        // the App as provided("accessibilitySettings")
        accessibilitySettings: { kind: "record", name: "AccessibilitySettings" },
        // Is the page this app lives on VISIBLE — the browser's Page Visibility
        // fact (visibilitychange), fed live: false when the tab is hidden, the
        // window minimized, or the display asleep; true again on return. The
        // native host feeds the same slot from its own occlusion signal. Ambient
        // motion gates itself on it — `running = { … && app.pageVisible }` — and
        // a `Time` member pauses itself on it (time.ts), emptying the clock, so a hidden
        // page books no frames at all. (A browser window merely COVERED by
        // another window may still read true — Safari does not report occlusion;
        // Chrome and the mac host do.) Same fact for an embedded app: visibility
        // is per-document, so an island inherits its page's.
        pageVisible: { kind: "boolean" },
        // Whether the app fills the screen. Two-way: the host feeds it (the person
        // pressing Esc, the browser's own control), and writing it asks the host to
        // enter or leave — from a press, since a browser enters full screen only
        // for one. A request the browser refuses leaves it false.
        fullScreen: { kind: "boolean" },
        // Whether the app holds changes it hasn't saved yet — a fact the program
        // states (`unsavedChanges = { app.sync.pending }`). The host asks before the
        // app goes while it is true: the browser's own "Leave site?" on closing or
        // leaving the page, and the Mac's edited mark on the window's close button,
        // with a question before the window closes.
        unsavedChanges: { kind: "boolean" },
        // "is this device built for touch?" — true when the device's PRIMARY pointer
        // is coarse (`pointer: coarse`): a phone or tablet, keyboard or not. A stable device fact (kept
        // live if the input changes) to size from; a hover reveal keys on
        // `lastPointerType`, and what follows the pointer on `pointerHovering`.
        touchFirst: { kind: "boolean" },
        // The rest of the device profile (boot.ts wireInputFacts). `hasTouch` /
        // `hasMouse` are what the device HAS (`any-pointer`), not what is
        // primary: a touch laptop is both, with touchFirst false. Size from
        // `touchFirst`; use `hasTouch` for a hit-target FLOOR on hybrids.
        hasTouch: { kind: "boolean" },
        hasMouse: { kind: "boolean" },
        // What the user JUST used — "mouse" | "touch" | "pen", live. The honest
        // answer on a hybrid, where the truth changes per gesture: drive hover-only
        // affordances from it, never layout.
        lastPointerType: { kind: "string" },
        // THE SAFE AREA — the region the device guarantees free of its own chrome
        // (a phone's notch/Dynamic Island, the home-indicator bar, rounded
        // corners). By default an app is LETTERBOXED inside it — the browser keeps
        // the box clear of the system chrome, the letterbox bars wear the app's
        // own fill (dom-backend attachRoot), and the four insets read 0. Declaring
        // `edges = cover` extends the app's box under the system chrome
        // (viewport-fit=cover, patched into the page's viewport meta at mount) and
        // the insets become live numbers — pinned chrome then places itself with
        // them (`y = { app.safeTop }`, a bottom bar's height + `app.safeBottom`).
        // Read at mount: `edges` is a fact about the app, not a runtime toggle.
        edges: enumType("SafeAreaMode", "safe", "cover"),
        // The live safe-area insets, in pixels — 0 while letterboxed (edges=safe,
        // or any desktop browser), the device's real insets under `edges = cover`,
        // re-read on rotation. Fed by the runtime (boot.ts wireSafeArea).
        safeTop: { kind: "number" },
        safeBottom: { kind: "number" },
        safeLeft: { kind: "number" },
        safeRight: { kind: "number" },
        // How much of `hostHeight`'s bottom is the browser's own RETRACTABLE
        // chrome — the band a collapsed toolbar will re-cover, and where a tap
        // summons it back instead of reaching the app. Fed by the runtime
        // (boot.ts): `hostHeight` minus the layout viewport, never negative.
        underlapBottom: { kind: "number" },
        // How much of the window's foot an on-screen keyboard covers — 0 with no
        // keyboard up, and on a desktop. Fed by the runtime (boot.ts).
        keyboardHeight: { kind: "number" },
        // The names this app EXPOSES to whatever hosts it (islands.md) — its own
        // attributes, read UP by a host island's `exposed("name", default)` or a
        // page's `app.exposed("name")`. The down direction is `app.hostProvided(…)`.
        exposes: { kind: "array", of: "string" },
        // `location` — where the user is (location.ts): `address`, the app's slice of
        // the URL, the FRAGMENT (docs/system-design/location.md), `waypoint`, the step
        // Back retraces but the URL never shows, and `reachedBy`, how the user reached
        // the entry they are on. A member, never replaced by assignment: the program
        // moves by writing `app.location.address` / `.waypoint`, and starts somewhere
        // other than "" by declaring its own, `location: Location [ address = "home" ]`.
        location: { kind: "class", of: "Location", required: true },
        // `history` — where the user has been: `back()`, `forward()`, `canGoBack`,
        // `canGoForward` (location.ts). The runtime's own member.
        history: { kind: "class", of: "History", required: true },
        // NOTE: live demo editing is NOT a base-App concern (capabilities.md §7 —
        // RULED shape 3, a class). The app-authored state (editing / liveCard /
        // liveSource) is instance-declared on the demo-hosting apps; the host-fed
        // channels the apps still read (demoSources / liveReport) are interim App
        // runtime surface in scaffold.ts LANGUAGE_API (like openURL), never schema
        // attrs. pageWeight / sourceLines are host-client writes with no Declare
        // reader — not language surface at all.
        // NOTE: app→host navigation is the `openURL(to)` METHOD (view.ts App), not an
        // attribute — a link/button CALLS it in an activation handler (capabilities.md
        // §6). The runtime channel it writes (`pendingNav`) is a plain host-polled
        // field, deliberately not a schema attribute, so no Declare source names it.
        // `appName` — the app's human name; hosts surface it where names go (today:
        // the browser page title, mirrored per settle by host-client; the extractor
        // reads the SETTLED value for the crawled page's <title>). A literal
        // (`appName = "Declare Calendar"`) or a constraint (the viewer derives the
        // viewed file's name) — an ordinary reactive attr, so "dynamic title" is
        // not a mechanism, just a binding. "" (the default) = no opinion; the host
        // keeps its served title.
        appName: { kind: "string" },
        // `language` — the language the program's text is in, as a BCP 47 tag ("en",
        // "fr-CA"): what a screen reader speaks it with, and a translator and a
        // crawler read. A top-level program's page carries it (<html lang>); an
        // embedded one's root, so a French program inside an English page is French.
        language: { kind: "string" },
        // `revealInset` — the scroll-margin analogue (location.md §0.5.4): a reveal
        // lands this many pixels short of the viewport top, clearing fixed chrome
        // (a 56px sticky header) without per-page marker views. One knob, app-wide.
        revealInset: { kind: "number" },
        // `crawlSeeds` — extra references the extraction crawl seeds beyond the
        // registry (location.md §0.8.2): computed locations worth emitting that no
        // rendered link reaches. An ordinary attribute; the extractor reads it at
        // t=0. Meaningless at runtime, harmless to set.
        crawlSeeds: { kind: "array" },
    },
    // The host-fed environment is read-only to user code (the runtime feeds it;
    // a set is a compile error) — like View's contentWidth/contentHeight. That
    // includes the page scroll offset and the free-pointer facts (boot.ts writes
    // them). `scrollY` here is App's OWN spec (view.ts) — a dead write before
    // this listing: App's spec shadows View's pusher, so assigning it never
    // moved the page anyway.
    readOnly: ["location", "history", "hostWidth", "hostHeight", "systemDark", "systemLanguages", "windowActive", "pageVisible", "touchFirst", "hasTouch", "hasMouse", "lastPointerType", "safeTop", "safeBottom", "safeLeft", "safeRight", "underlapBottom", "keyboardHeight", "scrollY", "pointerX", "pointerY", "pointerDown", "pointerHovering", "pointerOverText", "focusedView", "focusGeometry", "tooltipRequest"],
    // `onFollowLink(ref) -> ref'` — the app-scoped arrival hook (location.md §0.6):
    // follow() applies it ONCE to every arrival — a linked view, a prose href, a
    // cold URL, back/forward — before routing. Return the reference to proceed
    // with; "" vetoes. Declared as an EVENT so the checker admits the handler;
    // unlike the pointer family it is called BY follow and returns a value.
    //
    // `onReady()` — fired once, on the App only, when the first settle has
    // closed (tree standing, constraints wired, geometry computed) and before
    // anything presents: what it does is in the first frame the user sees. Boot
    // is the one transaction with no app handler in it, so its close is
    // DELIVERED; a handler's own change asks inline with afterSettle instead.
    //
    // `onArrive(target)` — the landing to onFollowLink's door (location.md §0.5.3-5):
    // the view the followed address names, delivered once it exists and has its
    // geometry — immediately if standing, or settles later when data builds it.
    // Declaring it replaces the built-in scroll landing; `reveal(target)` is
    // that default, callable from the handler.
    // `post` — the island bridge's inbound verb (islands design): a host
    // island's post(topic, payload) lands on an embedded tenant app as
    // onPost({ topic, payload }). Fires only on linked tenants. (`message`
    // belongs to the stream family — one event name, one payload shape.)
    events: ["followLink", "ready", "arrive", "hostMessage"],
};
// The text FACE attributes — the ones a text-rendering leaf needs and a
// container does not. They came OFF View (de-warting the geometry base) and now
// live with the leaves that draw glyphs. Each DEFAULTS to a provided value in
// the runtime class (`fontFamily = provided("fontFamily", "sans-serif")`), so
// setting one high on a container still cascades: the container provides it.
// Shared by Text, RichText, and TextInput (each renders text).
const FACE_ATTRS = {
    textColor: { kind: "color" },
    fontSize: { kind: "number" },
    fontFamily: { kind: "font" },
    fontWeight: FONT_WEIGHT,
    letterSpacing: { kind: "number" },
};
// `selectable` is a pure PROVIDED value, not a declared face slot on every text
// leaf: `selectable = true` on a container opts a whole subtree in, and each
// text leaf READS the nearest provided value. A true leaf (Text, TextInput)
// declares it so `Text [ selectable = false ]` overrides just that run; RichText
// does NOT declare it (a declared slot would shadow the container's provision
// for the flow children beneath it) — it and its flow read provided("selectable").
const SELECTABLE_ATTR = { selectable: { kind: "boolean" } };
// The rich-text STRUCTURE attributes — the parts a plain Text has no equivalent
// for (headings, links, inline/fenced code, the per-block layout map). Off View,
// onto RichText, each a provided read. Colors default null = the theme-aware
// house token.
const RICH_ATTRS = {
    headingColor: { kind: "color" },
    headingWeight: FONT_WEIGHT,
    linkColor: { kind: "color" },
    linkUnderline: { kind: "boolean" },
    codeColor: { kind: "color" },
    codeSize: { kind: "number" },
    codeFamily: { kind: "font", nullable: true },
    codeBackground: { kind: "color" },
    codeRule: { kind: "color" },
    richTextLayout: { kind: "record", name: "RichTextLayout" },
    // The named-style palette a `<span class>` references — on the rich BASE (so
    // Markdown has it too; its spans resolve the same way) and INHERITED like
    // every other name here, so an app names the palette once and every rich text
    // below takes it, a nearer one overriding. It was HTMLText's alone and set per
    // element, which is what made a look that follows the theme cost a line at
    // every use site.
    textStyles: { kind: "record", name: "TextStyles" },
    // Which named style each kind of element wears — `strong: "Figure"` — by a name
    // the palette above (or a `style` declaration) defines. Keys are the elements
    // rich text styles, never a class, so no class name is taken; inherited too.
    tagStyles: { kind: "record", name: "TagStyles" },
    // Which tags in the content build views, and of which class — `Chip: Chip`.
    // The map is the only way a tag becomes a view: content names a tag, never a
    // class, so what loaded text can build is what the program listed. Inherited.
    tagViews: { kind: "record", name: "TagViews" },
};
/** The BUILT-IN provided values — the names a container may set BARE (no type)
 *  to provide to its subtree, because the language already knows them: the text
 *  face, the rich-text structure, selection, icon size, and the theme record. A
 *  bare set of ANY OTHER undeclared name is a typo, not a provision (the near-miss
 *  diagnostic stays). A NEW provided value is introduced with a type where it is
 *  first provided (`density: number = 2`) — an ordinary instance-declared slot —
 *  so it is never a bare unknown name. */
export const BUILTIN_PROVIDED = new Set([
    ...Object.keys(FACE_ATTRS), ...Object.keys(RICH_ATTRS),
    "selectable", "iconSize", "lineHeight", "bodyColor", "fontScale",
    // text the system draws (a control's, a menu's): where nothing gives it a font, the theme's system face
    "systemText",
    // a container switched off: every control inside it is disabled
    "disabled",
]);
// Text (R3): a text run sized by native browser metrics when width/height
// aren't given. Its FACE (textColor/fontSize/fontFamily/fontWeight/letterSpacing)
// comes from FACE_ATTRS above — each a provided read, so a bare run inherits its
// region's style; the glyph color is the one `textColor` slot.
export const TextSchema = {
    name: "Text",
    base: ViewSchema,
    attrs: {
        ...FACE_ATTRS,
        ...SELECTABLE_ATTR,
        // Which kind of text this is (style.md Part V.1): its size and weight come from the theme's
        // type role where its region provides no face — body, title, heading, label, caption.
        textRole: enumType("TextRole", "body", "title", "heading", "label", "caption"),
        text: { kind: "string" },
        // The glyphs' drop shadow — the same shadow(…) value as the box slot.
        textShadow: { kind: "shadow" },
        // Wrapping (docs/system-design/text-and-markdown.md): a bounded-width run wraps by
        // default; `wrap = false` forces a single line. `textAlign` pairs with it.
        wrap: { kind: "boolean" },
        // Where a run with no width of its own wraps — and it then takes the width
        // of its widest line, so a bubble is as wide as its words up to this. 0 = one line.
        wrapWidth: { kind: "number" },
        // LINE CLAMP: at most this many lines, the last ending in an ellipsis that
        // FITS (measure.ts clampLines is the rule every renderer clamps through).
        // With `wrap = false` it is a one-line ellipsis.
        maxLines: { kind: "number" },
        // Did the clamp actually drop anything? Read-only and reactive — what a
        // "Show more" control binds to, and the reason a clamp is a fact about the
        // text rather than a look you have to infer.
        truncated: { kind: "boolean" },
        textAlign: enumType("TextAlign", "start", "center", "end", "left", "right"),
        italic: { kind: "boolean" },
        // Fill the glyphs with a gradient (or solid Fill), like the box `fill` —
        // overrides `textColor` when set. `textFill = { gradient("90deg", …) }`.
        textFill: { kind: "fill" },
        // Typographical treatments (paint/decoration; also carried by a run):
        // `textStroke` a glyph-contour stroke, `stroke(width, color)` (hollow text with textFill = transparent),
        // `textTransform` upper/lower/capitalize, `smallCaps`, `underline`, `strike`.
        textStroke: { kind: "glyphStroke" },
        textTransform: enumType("TextTransform", "none", "uppercase", "lowercase", "capitalizeWords"),
        smallCaps: { kind: "boolean" },
        // OpenType FIGURES. Two independent axes plus one toggle, named the way the
        // rest of the face is named — plainly, one idea per attribute:
        //   `numeralStyle`     the SHAPE of the digits (lining sit on the baseline at
        //                  cap height; oldstyle have ascenders and descenders)
        //   `numeralWidth` the ADVANCE — tabular means every digit is the same
        //                  width, so columns of figures line up
        //   `slashedZero`  a slash through the zero, beside `smallCaps`
        // `normal` on either axis is whatever the face does by itself, which is why
        // both `tabular` and `proportional` are sayable: a face may default to
        // either. They reach the renderers inside the family NAME (font-features.ts),
        // which is how the shared measurer comes to see exactly what paints.
        numeralStyle: enumType("NumeralStyle", "normal", "lining", "oldstyle"),
        numeralWidth: enumType("NumeralWidth", "normal", "tabular", "proportional"),
        slashedZero: { kind: "boolean" },
        underline: { kind: "boolean" },
        strike: { kind: "boolean" },
        // Leading, as a MULTIPLIER of fontSize (the Markdown/RichText convention:
        // the line box is round(fontSize × lineHeight)). `0` — the default — means
        // the font's natural line box (ascent + descent), which is also what keeps
        // a single-line label's geometry byte-identical to the pre-attribute
        // rendering. Wrapped height, contentHeight, and the `y = center` ink band
        // all follow it.
        lineHeight: { kind: "number" },
        // Author-facing font metrics (compositing.md Part III) — read-only,
        // reactive intrinsics of the EFFECTIVE font, measured (not read from
        // tables — see text.ts). `baseline` is the y of the first baseline
        // inside the view, the cross-font/cross-size alignment fact.
        ascent: { kind: "number" },
        descent: { kind: "number" },
        capHeight: { kind: "number" },
        xHeight: { kind: "number" },
        baseline: { kind: "number" },
    },
    readOnly: ["ascent", "descent", "capHeight", "xHeight", "baseline"],
};
// Image (R3): an async-loaded bitmap. `fit` (ImageFit) was the first built-in
// enum-typed attribute (language §6) — how the bitmap meets the box, CSS's
// object-fit.
const ImageSchema = {
    name: "Image",
    base: ViewSchema,
    attrs: {
        source: RESOURCE_PATH,
        // load only when about to be seen, on screen first (image-priority.ts)
        lazy: { kind: "boolean" },
        // `cover`/`contain` (2026-08-06, assessment 1.1): the aspect-PRESERVING
        // fits — contain letterboxes inside the box, cover fills and crops it —
        // beside the axis stretches, which distort by design.
        fit: enumType("ImageFit", "none", "width", "height", "both", "cover", "contain"),
        // Where an aspect-preserving fit sits in the box (graphics-pass.md §4):
        // `contain` letterboxes on one axis and `cover` crops on one — this says
        // which end the picture keeps. `center` (the default) is what the fits
        // always did; CSS's object-position, as two tokens.
        alignX: enumType("FitAlign", "start", "center", "end"),
        alignY: enumType("FitAlign", "start", "center", "end"),
        // A color multiplied over the bitmap's ALPHA (compositing.md §3.4): the
        // one-mask-asset, many-colors idiom — result color = tint, shape = the
        // bitmap's alpha, exactly template-image rendering. null (the default) =
        // the untouched bitmap. `tint = { @theme.colorAccent }` is the canonical read.
        tint: { kind: "color" },
        // NINE-SLICE (nine-slice.ts): where to cut the bitmap so it stretches to any size with its corners
        // kept — one number for all four sides, four for [top, right, bottom, left], in the image's own
        // pixels. null (the default) = the plain fit.
        slice: { kind: "inset", nullable: true },
        // READ-ONLY (below): the load lifecycle as two facts, surfaced 2026-07-30
        // (David's ruling) when the network-transport tests found them unreadable
        // from constraints. `loaded` = a bitmap has landed (the placeholder
        // derives from it: `visible = { !pic.loaded }`); `failed` = the CURRENT
        // source's load failed (the broken-avatar fallback), reset when a new
        // load starts.
        loaded: { kind: "boolean" },
        failed: { kind: "boolean" },
        // The bitmap's intrinsic size — zero until `loaded`. What an aspect-true
        // layout derives from: `height = { pic.width * pic.naturalHeight / Math.max(1, pic.naturalWidth) }`.
        naturalWidth: { kind: "number" },
        naturalHeight: { kind: "number" },
    },
    readOnly: ["loaded", "failed", "naturalWidth", "naturalHeight"],
};
// Media (2026-08): the transport family's abstract base — the Stream
// arrangement (documented, inheritable, uninstantiable; in this table, not the
// tag registry). The transport is ATTRIBUTES rather than controls: `playing`
// and `position` are the two-way pair (author writes, runtime writes back, on
// the `scrollY` pattern); `duration`/`buffering` are facts to derive from. No
// player chrome ships here: a scrubber is an application. Video adds the
// picture; Audio adds nothing, which is the point.
const MediaSchema = {
    name: "Media",
    base: ViewSchema,
    attrs: {
        source: RESOURCE_PATH,
        playing: { kind: "boolean" },
        loop: { kind: "boolean" },
        muted: { kind: "boolean" },
        position: { kind: "number" },
        volume: { kind: "number" },
        playbackRate: { kind: "number" },
        // READ-ONLY: the clip's own facts, for constraints to derive from
        ended: { kind: "boolean" },
        duration: { kind: "number" },
        buffering: { kind: "boolean" },
        loaded: { kind: "boolean" },
        failed: { kind: "boolean" },
    },
    readOnly: ["ended", "duration", "buffering", "loaded", "failed"],
    events: ["ended"],
};
// Video: Media plus the picture — Image's twin. The natural size arrives with
// the metadata; `fit` is Image's vocabulary, same meanings.
const VideoSchema = {
    name: "Video",
    base: MediaSchema,
    attrs: {
        fit: enumType("ImageFit", "none", "width", "height", "both", "cover", "contain"),
    },
};
// Audio: Media with nothing to look at — a faceless leaf whose box means
// nothing. `muted` defaults FALSE (sound is its only product; autoplay refusal
// is handled by `playing` snapping back, not by shipping it silent), and
// `inMemory` holds a short sound whole instead of streaming it.
const AudioSchema = {
    name: "Audio",
    base: MediaSchema,
    attrs: {
        // a short sound held whole in memory, started at once, its plays overlapping (audio.ts)
        inMemory: { kind: "boolean" },
    },
};
// Island — the abstract boundary box (schema-only, like Media and Stream: documented,
// inherited, never constructed). A leaf View whose BOX is owned by Declare — it lays out
// and obeys constraints like any view — and whose INTERIOR belongs to a tenant: web
// content (DOMIsland) or a Declare program (AppIsland). What both share is the
// boundary: values offered down (`provides`), values exposed up (`exposed(…)`), and the
// verbs both ways (`post(…)`, onPost).
const IslandSchema = {
    name: "Island",
    base: ViewSchema,
    attrs: {
        // The names of the values this island offers what it HOSTS (islands.md):
        // each resolves as `provided("name")` would at the island — its own value
        // first, then its ancestors — and the hosted side reads it with
        // `app.hostProvided("name", default)` (a Declare program) or the handle's
        // `hostProvided` / `watchProvided` (web content). Values only; a name
        // not listed here never crosses.
        provides: { kind: "array", of: "string" },
    },
    // `post` — the island's inbound verb: the hosted side's post(topic,
    // payload) lands here as onPost({ topic, payload }). The outbound half is
    // the island's own post() method; standing values cross as `provides`
    // (down) and `exposed(…)` (up).
    events: ["post"],
};
// DOMIsland (web content in a box): `source` names what it shows — a module (`.js`/
// `.mjs`, its export after `#`) mounted into the box, or a page shown in a frame — on
// every renderer and host alike, resolved as an Image's source is. `slot` is the key a
// page embedding the program finds the box by (the DOM backend reflects it as
// `data-declare-slot`) to mount content of its own into it. The one sanctioned way to
// web content, kept behind a named view so bodies stay DOM-free.
const DOMIslandSchema = {
    name: "DOMIsland",
    base: IslandSchema,
    attrs: {
        source: RESOURCE_PATH,
        slot: { kind: "string" },
    },
};
// AppIsland (a Declare program in a box): `program` names it, and its host mounts it as
// a child app (island.ts AppIsland). `address`, `place` and `departedPlace` carry where
// the program is, both ways; `containOverlays` keeps its overlays inside the box.
const AppIslandSchema = {
    name: "AppIsland",
    base: IslandSchema,
    attrs: {
        program: RESOURCE_PATH,
        containOverlays: { kind: "boolean" },
        address: { kind: "string" },
        place: { kind: "string" },
        departedPlace: { kind: "string" },
        // the mounted program's `appName`, reflected UP by the host so a hosting
        // window can title itself by the child (the viewer names its window by
        // the file it is showing). Host-fed; "" until a child is up.
        childName: { kind: "string" },
    },
    // The host mirrors the child's name up (dom-backend name-mirror); a program
    // write would be overwritten at the child's next settle.
    readOnly: ["childName"],
    // `navigate` — the hosted program's openURL(to) / openWindow(to), delivered to
    // the island when it declares onNavigate (island.ts islandNavigation), else
    // carried out by the page.
    events: ["navigate"],
};
// NativeText (native-text.ts; docs/system-design/editing-values.md §4.9): the native
// text element a field is made of — a NODE that makes the view it sits in a native
// <input>/<textarea> (DOM in-box, canvas overlay, NSTextField on the Mac), so caret,
// selection, composition, undo and accessibility are the platform's. What the field
// means (its value, `admit`/`commit`, judging) is the library's TextInput, a
// ValueControl; this node only carries text across the seam.
const NativeTextSchema = {
    name: "NativeText",
    base: NodeSchema,
    attrs: {
        ...FACE_ATTRS,
        text: { kind: "string" },
        placeholder: { kind: "string" },
        placeholderColor: { kind: "color", nullable: true },
        multiline: { kind: "boolean" },
        wrap: { kind: "boolean" },
        // a multi-line field whose Return ends the edit and is the field's (a chat composer); Shift-Return types the break
        enterSubmits: { kind: "boolean" },
        spellcheck: { kind: "boolean" },
        numeralWidth: enumType("NumeralWidth", "normal", "tabular", "proportional"),
        textAlign: enumType("TextAlign", "start", "center", "end", "left", "right"),
        italic: { kind: "boolean" },
        // what the field holds, told to the platform: autofill, keyboard, capitalization (purpose.ts)
        purpose: enumType("InputPurpose", ...PURPOSE_NAMES),
        concealed: { kind: "boolean" },
        // false: no caret and no selection highlight while focused (TextInput.showsCaret)
        showsCaret: { kind: "boolean" },
        // the native selection's ends, as the person moves them; `select()` is the write half
        selectionStart: { kind: "number" },
        selectionEnd: { kind: "number" },
        // the text's own height at the field's face, padding excluded
        textHeight: { kind: "number" },
    },
    readOnly: ["selectionStart", "selectionEnd", "textHeight"],
    events: [],
};
// RichText (docs/system-design/text-and-markdown.md): the ABSTRACT family of flowing,
// structured, styled text. An abstract base (ABSTRACT_SCHEMAS): it names no format, so
// neither `RichText [ ]` nor `class X extends RichText` is accepted — but it anchors the
// chain and holds what `Markdown` and `HTMLText` share: the prose tuning attributes and
// the `link` event. You always write one of its two concrete formats, which differ ONLY
// in how they parse their source.
export const RichTextSchema = {
    name: "RichText",
    base: ViewSchema,
    attrs: {
        ...FACE_ATTRS,
        ...RICH_ATTRS,
        // Prose tuning: `lineHeight` is a leading multiplier on the natural line box
        // (1 = tight, the default; 1.5 = airy); `bodyColor` overrides the running-text
        // color (null = the theme-aware house body). Body size/weight/tracking follow
        // the ambient text style (fontSize/fontWeight/letterSpacing), like a `Text`.
        lineHeight: { kind: "number" },
        // LINE CLAMP over the whole FLOW (not per block): headings, paragraphs and
        // list items are counted in document order, the last kept line ends in an
        // ellipsis, and blocks past the budget are never built. A block that is not
        // flowed prose — a table, a code block, a rule, an image — spends the lines
        // its height occupies. `truncated` says whether anything was dropped.
        maxLines: { kind: "number" },
        truncated: { kind: "boolean" },
        // The line length a rich text with no width of its own wraps at (640, the
        // reading measure, unless set); it then takes the width of its widest line.
        wrapWidth: { kind: "number" },
        // How every paragraph's and heading's lines sit across the flow's width, as a
        // Text's do: start (the default), center, end, left, right — start and end by the
        // text's direction. A table's columns keep their own alignment.
        textAlign: enumType("TextAlign", "start", "center", "end", "left", "right"),
        bodyColor: { kind: "color" },
        // `fontScale` multiplies every type size in the flow (body, headings, code), on
        // top of the theme's text size (the person's, times the app's `textSize`), which
        // the flow follows by itself; 1 = no more than that. Not `scale`, which on every
        // view is a transform.
        fontScale: { kind: "number" },
        // The y of the FIRST line's baseline in this box — the fact a baseline-
        // aligning layout reads (`align = baseline` on SimpleLayout/WrappingLayout).
        // A flow claims its first line, by the same strut-and-growth arithmetic the
        // canvas flow paints by, on either backend. Null when the document does not
        // open with prose (a table, list, code fence or rule first) — then it
        // declares none, and a baseline row refuses it by name. Read-only, reactive.
        baseline: { kind: "number" },
    },
    readOnly: ["baseline"],
    // A link (`[text](url)` / `<a href>`) was clicked — `onLink(href)`. The runtime
    // supplies mechanism only (the click + href); the app dispatches policy (scroll,
    // route, or `app.openURL(href)`). Unhandled links follow the app's link rule: `#…` in-app, anything else `app.openURL(href)`.
    events: ["link"],
};
// Markdown: rich content authored in Markdown (`text`), parsed (md.ts) to the
// block tree the RichText engine renders — literal or computed/streamed, reactive.
const MarkdownSchema = {
    name: "Markdown",
    base: RichTextSchema,
    attrs: {
        text: { kind: "string" },
    },
};
// HTMLText: the sibling of Markdown for content authored (or LOADED) as a
// WHITELISTED HTML subset. `html` is parsed at render time against a fixed tag
// set (html.ts) into the SAME block tree Markdown renders. `unsupported` chooses
// the behaviour for a tag outside the set — `strip` (unwrap, keep text) or
// `error` (throw) — so loaded/untrusted content is never silently mangled.
const HTMLTextSchema = {
    name: "HTMLText",
    base: RichTextSchema,
    attrs: {
        html: { kind: "string" },
        unsupported: enumType("UnsupportedTags", "strip", "error"),
    },
};
// Layout strategies (R7). The abstract base IS in the name table so a class
// may extend it (`class X extends Layout [ place() { … } ]` — a strategy
// authored in Declare, library or app); writing `layout: Layout [ ]` as a USE
// names no arrangement and reports a pointed error (checkClassValue).
// SimpleLayout is the stacking idiom: siblings along `axis`, `spacing` apart
// (negative overlaps), invisible skipped.
const LayoutSchema = {
    name: "Layout",
    base: NodeSchema,
    attrs: {
        // glide the children to their new places when the arrangement changes
        // discretely (layout.ts $installGlide), over `duration` ms
        glides: { kind: "boolean" },
        duration: { kind: "number" },
    },
};
// SimpleLayout — the stacking layout, built in (classes/simple-layout.ts): its settings typed by
// Declare's own value types, so `axis = x` and `align = center` are the same bare tokens they were
// when the library declared them.
const SimpleLayoutSchema = {
    name: "SimpleLayout",
    base: LayoutSchema,
    attrs: {
        axis: enumType("LayoutAxis", "x", "y"),
        spacing: { kind: "number" },
        align: enumType("CrossAlign", "none", "start", "center", "end", "baseline", "stretch"),
        // The run from its far end: the first child at the end edge and the rest back toward the
        // start, on either axis — within the view's own room, or the run's length where the view is
        // sized by its children. Nothing reverses by default; a row that reads right to left asks for it:
        // reversed = { @direction == "rightToLeft" }.
        reversed: { kind: "boolean" },
    },
};
// Data nodes (R8, language §9). A Dataset holds embedded JSON — its body is
// the raw `{ }` region — OR derives its value from `contents = { … }`, a
// constraint over other reactive state (a derived collection: recompute is
// dep-gated, and keyed replication turns the new value into O(changed) view
// work). A DataSource is a Dataset whose value arrives from `url`. Their
// lifecycle state is DECLARED, and marked `readOnly` — read-only is exactly
// what that field is for (View.hovered, App.systemDark and Stream.status all do
// this). It was once omitted instead, reasoning that "not author-settable"
// meant "absent"; the cost was that `.value`, `.loaded` and the rest reached
// no generated reference at all, so declare-model.json denied attributes the
// guide teaches. Neither is a View: they
// sit in the tree as named members with no visual incarnation (descendsFrom
// "Dataset" is the checker's data-node test, like "Layout" for strategies).
const DatasetSchema = {
    name: "Dataset",
    base: NodeSchema,
    // `contents` is a derived Dataset's value, always a `{ }` constraint (the
    // JSON body is the literal alternative). checkDataNode enforces the `{ }`
    // form and a code value bypasses `kind` in checkAttr — but the TYPED
    // surface flows from this kind, so it is `object` (any): a derived
    // dataset computes arbitrary structure (the records door made the old
    // `string` formality a real typecheck error).
    attrs: {
        contents: { kind: "object" },
        // The optional data shape (B4, language §9): validate on receipt, check
        // `:path`s statically, declare the identity field. Presence is the only
        // switch — the `:path` surface never changes.
        schema: { kind: "dataschema" },
        // The parsed data itself. `contents` is the author's WRITE slot; this is
        // the read one, and the structural verbs (set/insert/removeAt/move) are
        // how it changes.
        value: { kind: "object" },
        // Where what it holds is kept from one visit to the next.
        storage: { kind: "class", of: "DeviceStorage" },
    },
    readOnly: ["value"],
};
// DeviceStorage — what a Dataset's `storage` is: the dataset starts with what is kept under
// `storageKey`, and its changes are kept as they are made (classes/local-storage.ts). The abstract
// base, in the table and not in the tag registry, as Stream is; LocalStorage is the one a program
// writes. How a read or a save failed is told as a DataSource tells it.
const DeviceStorageSchema = {
    name: "DeviceStorage",
    base: NodeSchema,
    attrs: {
        storageKey: { kind: "string" },
        failed: { kind: "boolean" },
        failure: enumType("StorageFailure", "none", "full", "blocked", "unreadable"),
        error: { kind: "string" },
    },
    readOnly: ["failed", "failure", "error"],
    events: ["error"],
};
const LocalStorageSchema = { name: "LocalStorage", base: DeviceStorageSchema, attrs: {} };
// Node — the plain object-graph atom, exposed as a user-subclassable base. A
// `class X extends Node [ … ]` is a non-visual node with author-declared attributes and methods: a controller,
// a service, a coordinator (the base schema is empty; the CLASS supplies its
// own decls, exactly as a View subclass does). `descendsFrom "Node"` is the
// test that admits these — and ONLY these: View/Layout have their own roots,
// and Dataset/Animator/State keep theirs, so this does not silently open them.
/** A closed set whose members are STRINGS a program writes in quotes —
 *  `method = "POST"` — as distinct from enumType's token vocabularies
 *  (`credentials = include`). The AttrType is the same enum the authored
 *  literal unions produce (its name IS the written union), so the coercer,
 *  the scaffold and the reference all treat it as one: membership checked at
 *  compile in a slot AND in a { } body, spelled as it always was. Built for
 *  method/format (2026-09-05): both were `kind: "string"` with the union only
 *  on the runtime class, invisible to programs — `method = "PATCHE"` passed
 *  every rung and failed at the fetch. */
const literalUnion = (...members) => ({ kind: "enum", name: members.map((m) => JSON.stringify(m)).join(" | "), tokens: [...members] });
// Why a request or a connection failed — DataSource.failure and Stream.failure
// share the one vocabulary (data.ts RequestFailureKind).
const REQUEST_FAILURE = enumType("RequestFailure", "none", "unsent", "offline", "networkError", "timedOut", "rejected", "serverError", "unreadable");
const DataSourceSchema = {
    name: "DataSource",
    base: DatasetSchema,
    attrs: {
        url: RESOURCE_PATH,
        // "json" (default), "text" or "bytes" — what the fetched bytes are (data.ts).
        format: literalUnion("json", "text", "bytes"),
        // "GET" (default) or a body-carrying verb — a non-GET sends `body` (A9).
        method: literalUnion("GET", "POST", "PUT", "PATCH", "DELETE"),
        // the non-GET request payload: an object/array (JSON-encoded) or a string.
        body: { kind: "object" },
        // auto-fetch on url arrival/change (data.ts maybeAuto) — the opt-in for
        // REACTIVE addresses; explicit fetch() stays the default discipline.
        autoFetch: { kind: "boolean" },
        // How the browser handles cookies, TLS client certs and auth headers —
        // the Fetch API's three credentials modes. Tokens are camelCase, and
        // data.ts maps `sameOrigin` to the wire's `same-origin`, exactly as `blendMode`
        // maps colorDodge → color-dodge: a hyphen cannot be a token (it is
        // subtraction), and the language spells closed sets as tokens, not strings.
        credentials: enumType("RequestCredentials", "omit", "sameOrigin", "include"),
        // Request headers — a plain record, merged over what the source sets for
        // itself (a JSON body's Content-Type). Reactive, so an auth token that
        // lands later is an ordinary value change: the API-keyed and Bearer-token
        // endpoints that ARE most real GraphQL/REST services were unreachable
        // through this class until it existed (field report, 2026-09-04).
        headers: { kind: "object" },
        // Seconds a request may go with NOTHING arriving (no connection, no
        // headers, a gap in the body) before it is given up as `timedOut`; 0 = no
        // limit. Silence, not total time: a large reply that keeps arriving never
        // times out (data.ts $request).
        timeout: { kind: "number" },
        // ── the lifecycle, read-only (see the note above DatasetSchema) ────────
        // Two kinds of fact. `loaded` is about the VALUE: a document is present,
        // and stays present through a refetch. `loading` and `failed` are about
        // the REQUEST: one in flight, the last one refused. Constraints read
        // these — an entry screen is `visible = { !data.loaded }`, a refresh
        // indicator `visible = { data.loading }`, not a flag someone remembers
        // to flip.
        loaded: { kind: "boolean" },
        loading: { kind: "boolean" },
        failed: { kind: "boolean" },
        // What went wrong as one line, and what the SERVER said, kept apart:
        // `statusCode` is 0 until a reply arrives (distinct from every real code),
        // `errorBody` is the refusal's payload, parsed when it is JSON.
        error: { kind: "string" },
        // WHY the last request failed, as a closed set — what to do next differs
        // by kind, and so does whether a write was carried out (data.ts
        // RequestFailureKind)
        failure: REQUEST_FAILURE,
        statusCode: { kind: "number" },
        errorBody: { kind: "object" },
        // the shape a refusal's body is declared to have: types `errorBody` and is
        // checked against it on arrival, as `schema` is for `value`
        errorSchema: { kind: "dataschema" },
        // the reply's headers, names lowercased; null before a reply
        responseHeaders: { kind: "object" },
    },
    readOnly: ["loaded", "loading", "failed", "failure", "error", "statusCode", "errorBody", "responseHeaders"],
    // fired when a fetch lands, after value+flags settle — the imperative
    // arrival hook (constraints keep deriving from .loaded); `error` its mirror,
    // when a fetch fails, after failed/error/statusCode are set
    events: ["load", "error"],
};
// Animation v1 (animation.md §1). An Animator is an ordinary twin-table
// class — schema here, runtime class in instantiate.ts — NOT a keyword.
// Like Dataset it is a non-visual node (base null: it descends from nothing,
// and `descendsFrom(schema, "Animator")` is the checker's animator test), but
// unlike Dataset it carries the on* handlers (its `events`) and built-in
// start()/stop(). `attribute` is the one slotref (the target slot it drives,
// numeric-checked against the target at the element walk); `target` is not
// surface in v1 (it defaults to the parent node). `from` is number-typed —
// omit it to sample the target's current value; the runtime default is null.
const AnimatorSchema = {
    name: "Animator",
    base: NodeSchema,
    attrs: {
        // the node it moves: its view (the default), or one it names, as LZX's could
        // (a choreography's members move views across a program: animator-group.ts)
        target: { kind: "class", of: "Node" },
        attribute: { kind: "slotref" },
        to: { kind: "number" },
        from: { kind: "number" },
        duration: { kind: "number" },
        repeat: { kind: "number" },
        easing: { kind: "easing" },
        relative: { kind: "boolean" },
        started: { kind: "boolean" },
        paused: { kind: "boolean" },
        // THE TWO FACTS OF MOTION (animator.ts): `running` — a journey is in
        // flight; `arrived` — the run reached its destination on its own (the
        // animation twin of a DataSource's .loaded). `started` is the request.
        running: { kind: "boolean" },
        arrived: { kind: "boolean" },
    },
    // The animator computes both; a program write would be overwritten by the
    // very next tick. Start/stop are the verbs; these are the facts.
    readOnly: ["running", "arrived"],
    // Bare event names (like View's ["click", …]); handlerName() prefixes `on`,
    // so these answer the onStart / onStop / onRepeat handlers (animation.md §1).
    events: ["start", "stop", "repeat"],
};
// AnimatorGroup (animation.md §1, §4) — coordinates several animators, running
// them `sequential` (default) or `simultaneous`. Its own animatable attrs (to /
// from / duration / easing / relative / attribute) are the LZX default-cascade:
// a member that omits one inherits the group's. A separate twin-table entry
// (base null, like Animator) with its own family test `descendsFrom(schema,
// "AnimatorGroup")`; the checker routes a group to checkAnimatorGroupNode (its
// members are animators, not arbitrary children) with the group's target in
// context, and cascades the target through to its members.
const AnimatorGroupSchema = {
    name: "AnimatorGroup",
    base: NodeSchema,
    attrs: {
        target: { kind: "class", of: "Node" }, // cascaded to members that name none
        running: { kind: "boolean" }, // the two facts of motion, as on Animator
        arrived: { kind: "boolean" },
        attribute: { kind: "slotref" },
        to: { kind: "number" },
        from: { kind: "number" },
        duration: { kind: "number" },
        repeat: { kind: "number" },
        easing: { kind: "easing" },
        process: enumType("AnimatorOrder", "sequential", "simultaneous"),
        relative: { kind: "boolean" },
        started: { kind: "boolean" },
        paused: { kind: "boolean" },
    },
    readOnly: ["running", "arrived"],
    events: ["start", "stop", "repeat"],
};
// Spring (the follow half of the animation family) — a twin-table class
// that DESCENDS FROM Animator (base below), so the checker validates its
// `attribute` slotref against the target through the same animator path and it
// inherits `attribute`/`to`. Unlike Animator it drives its slot toward a LIVE,
// reactive `to` via spring physics; its own controls are the spring constants.
// Its feel is `duration` (inherited from Animator: here the main swing, in ms,
// as felt) and `bounce` (−1 to 1, 0 no overshoot), SwiftUI's two numbers; its
// speed is `velocity`; `hold(v)` is the hand on it (spring.ts). Animator's timed
// members are withheld: a spring follows `to`, it does not run from → to.
const SPRING_IS_NOT_TIMED = "a Spring follows its 'to' live; it has no timed run";
const SpringSchema = {
    name: "Spring",
    base: AnimatorSchema,
    attrs: {
        bounce: { kind: "number" },
        velocity: { kind: "number" },
        epsilon: { kind: "number" },
    },
    withheld: {
        // in an AnimatorGroup it is where the spring starts when its group starts it (check.ts)
        from: `${SPRING_IS_NOT_TIMED}: it starts from where its attribute is (write the attribute, or hold(v), to start it elsewhere; in an AnimatorGroup, 'from' is where it starts when its group starts it)`,
        easing: `${SPRING_IS_NOT_TIMED}: its curve is its physics, set by 'duration' and 'bounce'`,
        repeat: `${SPRING_IS_NOT_TIMED}: for a loop, use an Animator with repeat`,
        relative: `${SPRING_IS_NOT_TIMED}: its 'to' is where it goes`,
        started: `${SPRING_IS_NOT_TIMED}: it moves whenever 'to' does — gate it in 'to' ({ ready ? 1 : 0 })`,
        paused: `${SPRING_IS_NOT_TIMED}: to hold it still, hold(v) it`,
        stiffness: "a Spring is described by 'duration' (ms) and 'bounce' (−1 to 1)",
        damping: "a Spring is described by 'duration' (ms) and 'bounce' (−1 to 1)",
        mass: "a Spring is described by 'duration' (ms) and 'bounce' (−1 to 1)",
    },
};
// Keep (keep.ts) — a member of an AnimatorGroup that holds an attribute of any type
// at a value for the group's run and gives it back at its end. An Animator by
// descent (a group member, with `target` and `attribute`); its timed surface is
// withheld, and its attribute need not be a number (check.ts).
const KEEP_IS_NOT_A_MOTION = "a Keep holds its attribute at 'value' for its group's run; it does not move it";
const KeepSchema = {
    name: "Keep",
    base: AnimatorSchema,
    attrs: {
        value: { kind: "object", written: "any" }, // any value: a number, a view, a color …
    },
    withheld: {
        to: `${KEEP_IS_NOT_A_MOTION}: the value is 'value'`,
        from: KEEP_IS_NOT_A_MOTION, easing: KEEP_IS_NOT_A_MOTION, duration: KEEP_IS_NOT_A_MOTION,
        repeat: KEEP_IS_NOT_A_MOTION, relative: KEEP_IS_NOT_A_MOTION,
        started: `${KEEP_IS_NOT_A_MOTION}: its group starts it`, paused: KEEP_IS_NOT_A_MOTION,
    },
};
// Momentum (momentum.ts) — a throw with no target: it coasts from `velocity`,
// slowing by `friction`, and rests where the speed runs out; `min`/`max` hand it to
// an edge spring (`duration`, `bounce`); `snap` lands it exactly on a resting point;
// `rest` says where. It descends from Animator for the slot check and the two facts
// of motion; the timed members, and `to`, are withheld.
const MOMENTUM_HAS_NO_TARGET = "a Momentum coasts from its speed; it has no target";
const MomentumSchema = {
    name: "Momentum",
    base: AnimatorSchema,
    attrs: {
        velocity: { kind: "number" },
        friction: numericEnumType("MomentumFriction", [0.01, 1000], "normal", "fast"),
        min: { kind: "number" },
        max: { kind: "number" },
        snap: { kind: "array", of: "number" },
        rest: { kind: "number" },
        bounce: { kind: "number" },
        epsilon: { kind: "number" },
    },
    readOnly: ["rest"],
    withheld: {
        to: `${MOMENTUM_HAS_NO_TARGET}: it rests where its speed runs out ('rest'); 'snap' chooses resting points, 'min'/'max' bound it; a target is a Spring's`,
        from: `${MOMENTUM_HAS_NO_TARGET}: it starts from where its attribute is`,
        easing: `${MOMENTUM_HAS_NO_TARGET}: it slows as a scroll does; 'friction' sets how fast`,
        repeat: MOMENTUM_HAS_NO_TARGET,
        relative: MOMENTUM_HAS_NO_TARGET,
        started: `${MOMENTUM_HAS_NO_TARGET}: hold(v) it while the hand moves it, and it coasts when the hold ends; start() coasts from its 'velocity'`,
        paused: `${MOMENTUM_HAS_NO_TARGET}: to hold it still, hold(v) it`,
    },
};
// Time (time.ts) — the clock as a class: a non-visual member whose FACTS
// (`now`, and the local-zone `year month day hour minute second weekday`) are
// reactive inputs any { } derives from, and whose `onTick(dt)` is the one
// per-frame handler, for integration. `tick` names the resolution — `frame`
// rides the shared clock; the calendar tiers are aligned alarms (`minute`
// fires when the minute turns). Numbers, never strings: formatting is the
// app's (a subclass attribute + Intl). Built on the GENERIC path (registry
// TAGS, like Node), so it is subclassable — `class DesktopClock extends Time
// [ tick = minute, text: string = { … this.now … } ]`. Heartbeat folded in
// here 2026-08-29: it was exactly `Time [ tick = frame ]`.
// Location (location.ts): where the user is. `address` is the shareable part (the
// URL's fragment), `waypoint` the step Back retraces but the URL never shows, and
// `reachedBy` how the user reached the entry they are on, and `animatedByBrowser` whether the browser
// showed that move itself — both written by the runtime.
const LocationSchema = {
    name: "Location",
    base: NodeSchema,
    attrs: {
        address: { kind: "string" },
        waypoint: { kind: "string" },
        reachedBy: enumType("ReachedBy", "follow", "address", "back", "forward"),
        animatedByBrowser: { kind: "boolean" },
    },
    readOnly: ["reachedBy", "animatedByBrowser"],
};
// History (location.ts): where the user has been. `back()` and `forward()` move
// through this app's own entries; the host says whether there is one either way.
const HistorySchema = {
    name: "History",
    base: NodeSchema,
    attrs: {
        canGoBack: { kind: "boolean" },
        canGoForward: { kind: "boolean" },
    },
    readOnly: ["canGoBack", "canGoForward"],
};
const TimeSchema = {
    name: "Time",
    base: NodeSchema,
    attrs: {
        tick: numericEnumType("ClockTick", [1, 2_147_483_647], "frame", "second", "minute", "hour", "day"),
        running: { kind: "boolean" },
        now: { kind: "number" },
        year: { kind: "number" },
        month: { kind: "number" },
        day: { kind: "number" },
        hour: { kind: "number" },
        minute: { kind: "number" },
        second: { kind: "number" },
        weekday: { kind: "number" },
    },
    readOnly: ["now", "year", "month", "day", "hour", "minute", "second", "weekday"],
    events: ["tick"],
};
// RuntimeMetrics (runtime-metrics.ts; memory.md): how a running program is doing.
// A member keeps `report` as a fact, live while something reads it, refreshed
// every `tick` ms, and fires `alert` as things happen; `RuntimeMetrics.report()`
// and `RuntimeMetrics.checkpoint(name)` are the static half (scaffold
// LANGUAGE_STATICS).
const RuntimeMetricsSchema = {
    name: "RuntimeMetrics",
    base: NodeSchema,
    attrs: {
        tick: { kind: "number" },
        report: { kind: "record", name: "RuntimeReport" },
    },
    readOnly: ["report"],
    events: ["alert"],
};
// The runtime SERVICES as classes (sources.ts): non-visual members whose
// handlers are called from outside the tree. Each declares the events it calls;
// a handler for one it doesn't is the ordinary typo'd-handler error. Fan-out is
// by instance — a menu, a dialog, and a menubar each holding a `KeyListener`
// member all hear the keyboard at once.
const KeysSchema = {
    name: "KeyListener",
    base: NodeSchema, // via the abstract Source (sources.ts)
    attrs: {},
    // navClaim: an overlay took (true) / released (false) the navigation keys
    // (keys.ts navClaim) — what a focus indicator stands down for.
    // commandHeld: the command key held alone for a moment (true), then let go
    // or joined (false) — when a panel of the shortcuts in force shows.
    events: ["keyDown", "keyUp", "navClaim", "commandHeld"],
};
// Streams (docs/system-design/streams.md, RULED 2026-07-29) — SSE and
// WebSocket as sources. One family, three names: the abstract `Stream` base
// carries the whole shared surface, and sits in this table but NOT the tag
// registry — documented, inheritable, uninstantiable, exactly the Media
// arrangement. `EventStream` is SSE; `Socket` is WebSocket plus send().
// status/error/open/last are READ-ONLY lifecycle intrinsics, as a
// DataSource's loaded/loading/failed are — computed for you, a compile
// error to assign. `retry` is
// the ruled reconnect policy: seconds between attempts after a loss the
// platform won't repair itself, visible in the declaration; 0 = none.
const StreamSchema = {
    name: "Stream",
    base: NodeSchema,
    attrs: {
        url: { kind: "string" },
        active: { kind: "boolean" },
        retry: { kind: "number" },
        status: enumType("StreamStatus", "closed", "connecting", "open", "retrying", "failed"),
        error: { kind: "string" },
        last: { kind: "string" },
        open: { kind: "boolean" },
        // seconds to wait for the connection to open (0 = no limit), and seconds
        // an open connection may go with nothing arriving before it is taken for
        // dead (0 = off) — streams.ts
        connectTimeout: { kind: "number" },
        idleTimeout: { kind: "number" },
        // why the last connection failed, and the last close's code and reason
        failure: REQUEST_FAILURE,
        closeCode: { kind: "number" },
        closeReason: { kind: "string" },
    },
    readOnly: ["status", "error", "last", "open", "failure", "closeCode", "closeReason"],
    events: ["message", "open", "close", "error"],
};
const EventStreamSchema = {
    name: "EventStream",
    base: StreamSchema,
    attrs: {
        // the named SSE event types to deliver (`listenTo = ["delta", "done"]`)
        // — EventSource cannot hear a named `event:` it was not asked for
        // (streams.md §2), and omission is SILENT, which is why the name carries
        // the contract: you hear what you listen to. Unnamed (default) messages
        // always arrive.
        listenTo: { kind: "array", of: "string" },
        // the request, when the stream is the reply to one (an AI model's answer
        // streamed back from a POST): the verb, headers, body and credentials
        // mode, as a DataSource sends them. A plain GET with none of these is the
        // platform's EventSource.
        method: literalUnion("GET", "POST", "PUT", "PATCH", "DELETE"),
        headers: { kind: "object" },
        body: { kind: "object" },
        credentials: enumType("RequestCredentials", "omit", "sameOrigin", "include"),
    },
};
const SocketSchema = {
    name: "Socket",
    base: StreamSchema,
    // bytes sent and not yet on the wire (streams.ts Socket.bufferedAmount)
    attrs: { bufferedAmount: { kind: "number" } },
    readOnly: ["bufferedAmount"],
};
// State (docs/system-design/states.md) — a twin-table class like Animator:
// non-visual (base null; family test descendsFrom(schema, "State")), carrying
// the one control attribute `applied` and the built-in verbs apply()/remove()/
// toggle() + on* handlers. Its BODY is special and does NOT check through the
// generic walk: `name = value` entries are OVERRIDES validated against the
// ENCLOSING view's schema, and `id: Type [ … ]` entries are a conditional
// child subtree destined for that view — so the checker routes a State node to
// checkStateNode (increment 1b), with the enclosing view's schema in context.
// Style — the look of a run of text with no view (classes/style.ts, style.md Part V.1): a class
// extending it sets the fields it changes; an instance in the tree is worn by a <span class> below
// it and passed to measureText and fillText. Its fields are Text's; each unset is null, the run's own.
const StyleSchema = {
    name: "Style",
    base: NodeSchema,
    attrs: {
        fontFamily: { kind: "font", nullable: true },
        fontSize: { kind: "number", nullable: true },
        fontWeight: { ...FONT_WEIGHT, nullable: true },
        italic: { kind: "boolean", nullable: true },
        letterSpacing: { kind: "number", nullable: true },
        lineHeight: { kind: "number", nullable: true },
        textColor: { kind: "color" },
        textFill: { kind: "fill" },
        textStroke: { kind: "glyphStroke" },
        textShadow: { kind: "shadow" },
        textTransform: { ...enumType("TextTransform", "none", "uppercase", "lowercase", "capitalizeWords"), nullable: true },
        smallCaps: { kind: "boolean", nullable: true },
        numeralStyle: { ...enumType("NumeralStyle", "normal", "lining", "oldstyle"), nullable: true },
        numeralWidth: { ...enumType("NumeralWidth", "normal", "tabular", "proportional"), nullable: true },
        slashedZero: { kind: "boolean", nullable: true },
        underline: { kind: "boolean", nullable: true },
        strike: { kind: "boolean", nullable: true },
    },
};
const StateSchema = {
    name: "State",
    base: NodeSchema,
    attrs: {
        applied: { kind: "boolean" },
    },
    events: ["apply", "remove"],
};
// Font — a typeface as an object in the tree (font.ts). A Font owns FontFace
// children; with none it is a system font naming `family`. `wait` and `late` are
// the loading policy; `loaded`/`failed` are the facts the runtime writes.
const FontSchema = {
    name: "Font",
    base: NodeSchema,
    attrs: {
        family: { kind: "string" },
        wait: { kind: "number" },
        late: enumType("FontLate", "swap", "keep"),
        loaded: { kind: "boolean" },
        failed: { kind: "boolean" },
    },
    readOnly: ["loaded", "failed"],
};
// FontFace — one file of a Font: where it comes from, the weight(s) it covers, italic.
const FaceSchema = {
    name: "FontFace",
    base: NodeSchema,
    attrs: {
        source: { kind: "faceSource" },
        weight: { kind: "faceWeight" },
        italic: { kind: "boolean" },
    },
};
/** Tag → schema: the checker's class registry. Must stay in step with
 *  instantiate.ts's tag → class table (layout strategies with its layout
 *  table, data nodes with its data table, animators with its animator table);
 *  R6 registers user classes into both. */
export const SCHEMAS = {
    View: ViewSchema,
    App: AppSchema,
    Text: TextSchema,
    Image: ImageSchema,
    // Media — the abstract transport base Video and Audio extend (playing/
    // position/duration/volume live here). In the table so the reference can
    // give it a page and the leaves inherit from a documented class; NOT in the
    // tag registry, so it stays uninstantiable — exactly Stream's arrangement.
    Media: MediaSchema,
    Video: VideoSchema,
    Audio: AudioSchema,
    Island: IslandSchema,
    DOMIsland: DOMIslandSchema,
    AppIsland: AppIslandSchema,
    NativeText: NativeTextSchema,
    RichText: RichTextSchema,
    Markdown: MarkdownSchema,
    HTMLText: HTMLTextSchema,
    Layout: LayoutSchema,
    SimpleLayout: SimpleLayoutSchema,
    Dataset: DatasetSchema,
    DataSource: DataSourceSchema,
    DeviceStorage: DeviceStorageSchema,
    LocalStorage: LocalStorageSchema,
    Animator: AnimatorSchema,
    AnimatorGroup: AnimatorGroupSchema,
    Spring: SpringSchema,
    Momentum: MomentumSchema,
    Keep: KeepSchema,
    Time: TimeSchema,
    Location: LocationSchema,
    History: HistorySchema,
    RuntimeMetrics: RuntimeMetricsSchema,
    Font: FontSchema,
    FontFace: FaceSchema,
    KeyListener: KeysSchema,
    // Stream — the abstract base EventStream/Socket extend (url/active/retry +
    // the read-only lifecycle intrinsics live here). In the table so the
    // reference documents it once and subclasses inherit checkably; NOT in the
    // tag registry, so it stays uninstantiable — the Media arrangement.
    Stream: StreamSchema,
    EventStream: EventStreamSchema,
    Socket: SocketSchema,
    State: StateSchema,
    Style: StyleSchema,
    Node: NodeSchema,
};
/** Does `schema`'s inheritance chain pass through a class named
 *  `ancestor`? The checker's kind test — "is this tag a Layout?", "may a
 *  class extend this base?" — kept name-based so per-program schema copies
 *  need no object identity discipline (names are unique per program). */
export function descendsFrom(schema, ancestor) {
    for (let s = schema; s !== null; s = s.base) {
        if (s.name === ancestor)
            return true;
    }
    return false;
}
/** The declared type of `name` on `schema`, walking the inheritance chain;
 *  null when no ancestor declares it. Own-key lookups, so an attribute named
 *  `toString` can't resolve through Object.prototype. */
export function attrType(schema, name) {
    for (let s = schema; s !== null; s = s.base) {
        if (Object.hasOwn(s.attrs, name))
            return s.attrs[name];
    }
    return null;
}
/** Is `name` a read-only attribute anywhere on this schema's base chain — a
 *  computed/intrinsic slot a constraint may read but nothing may set? Walks the
 *  chain exactly like attrType (a subclass inherits its base's read-only slots). */
export function isReadOnly(schema, name) {
    for (let s = schema; s !== null; s = s.base) {
        if (s.readOnly?.includes(name))
            return true;
    }
    return false;
}
/** The handler naming rule (click → onClick, and back), shared by the checker
 *  and dispatch — it lives in its own leaf so dispatch need not import this table. */
export { handlerName, eventOfHandler } from "./handlers.js";
/** EVENT NAME → the payload type its handler receives, as a TYPE NAME the
 *  scaffold can emit. Absent = the handler takes nothing.
 *
 *  Flat and global rather than per-schema because event names mean one thing
 *  across the language: `keyDown` is a KeyEvent whether it fires on a focused
 *  View or on a `Keys` member; `start`/`stop`/`repeat` mean the same on an
 *  Animator and an AnimatorGroup. The payload shapes themselves live in
 *  events.ts (the pointer family), keys.ts (KeyEvent), tip.ts (TooltipEvent) and
 *  focus.ts (FocusGeometry) — this table is only the mapping.
 *
 *  This is what makes a handler's parameter checkable: the scaffold emits each
 *  event's handler on the declaring class with this signature, so a user
 *  handler that writes a WRONG type is an override mismatch (TS2416), exactly
 *  as TypeScript treats any other override. */
export const EVENT_PAYLOAD = {
    // one or more tracked values changed in this settle (their names, the value
    // each had before it, the value each has now)
    change: "ChangeEvent",
    // the single-point pointer family — view-local or root-space per handler
    click: "PointerEvent", doubleClick: "PointerEvent", hold: "PointerEvent",
    contextMenu: "PointerEvent",
    pointerDown: "PointerEvent", pointerMove: "PointerEvent",
    pointerOver: "PointerEvent", pointerOut: "PointerEvent",
    pointerUp: "PointerUpEvent", // …plus `canceled`
    // the resolved drag (docs/system-design/drag.md): a press that became a drag
    dragStart: "PointerEvent", drag: "PointerEvent", dragEnd: "DragEndEvent",
    touchStart: "TouchEvent", touchMove: "TouchEvent",
    touchEnd: "TouchEvent", touchCancel: "TouchEvent",
    pinchStart: "PinchEvent", pinch: "PinchEvent", pinchEnd: "PinchEvent",
    wheel: "WheelEvent",
    // the keyboard — the same normalized payload on a View and on `Keys`
    keyDown: "KeyEvent", keyUp: "KeyEvent",
    // value-carrying events
    navClaim: "boolean", // Keys: an overlay took/released the nav keys
    commandHeld: "boolean", // Keys: the command key held alone (true), let go (false)
    link: "string", // RichText: the href
    followLink: "string", // App: the reference being followed (onFollowLink returns the one to proceed with; "" vetoes)
    arrive: "View", // App: the landed-on view — the destination the followed address names, measured
    tick: "number", // Time: dt — seconds since the previous tick, clamped
    alert: "RuntimeAlert", // RuntimeMetrics: something grew, a frame ran long, an input was slow, something failed
    focusChange: "View", // Focus: the newly focused view
    geometry: "FocusGeometry",
    tooltip: "TooltipEvent",
    message: "StreamMessage", // Stream: data/type/id (streams.ts)
    filesOver: "FilesOverEvent", // View: files dragged over it — how many, where (files.ts)
    filesDrop: "FilesDropEvent", // View: the files dropped on it, and where
    clipboardCopy: "ClipboardEvent", clipboardCut: "ClipboardEvent", clipboardPaste: "ClipboardEvent", // View: the clipboard's representations (clipboard.ts)
    post: "IslandMessage", // Island bridge: { topic, payload } (view.ts)
    hostMessage: "IslandMessage", // App: a message from the host island, { topic, payload } (view.ts postToHost's other half)
    navigate: "IslandNavigation", // Island: a hosted program's navigation (island.ts)
    // payload-free: focus, blur, outsidePress, init, enter, load, ready,
    // start, stop, repeat, apply, remove, open, close, error
};
/** The payload TYPE NAMES, for "is this a legal written signature type?".
 *  Derived from the table so the two cannot drift. */
export const PAYLOAD_TYPE_NAMES = new Set([
    ...Object.values(EVENT_PAYLOAD),
    "Touch", // reachable through TouchEvent.touches
    "ValueChange", // reachable through ChangeEvent.changed
    "DrawContext", "DrawGradient", // the `draw(d: DrawContext)` context (draw.ts)
]);
/** Every event `schema` answers, base-first — the inheritance walk of
 *  attrType, over the events half of the declaration. */
export function eventsOf(schema) {
    const out = [];
    for (let s = schema; s !== null; s = s.base) {
        if (s.events !== undefined)
            out.unshift(...s.events);
    }
    return out;
}
//# sourceMappingURL=schema.js.map