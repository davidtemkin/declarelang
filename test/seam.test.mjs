// test/seam.test.mjs — the render seam's CONFORMANCE TABLE.
//
// Seven of `Surface`'s members are OPTIONAL (`setIgnoreScroll?(…)`), and every
// call site invokes them through `?.` — so a backend that never implements one
// type-checks perfectly and does nothing at runtime, forever, in silence. That
// optionality is what lets the seam grow without breaking four backends at
// once; it is also how `ignoreScroll` — a language attribute with a schema
// entry, a guide section, gesture pins and a bug hunt across two devices —
// came to not exist AT ALL on the native Mac backend, unnoticed for as long as
// it has existed. No pixel comparison can see an absence: `gate.mjs` shoots
// the desktop at scroll 0, where fixed chrome and ordinary chrome sit in
// exactly the same place, and reports a pass.
//
// So the seam's gaps are DECLARED below, each with a reason, and this test
// fails when the table and reality disagree IN EITHER DIRECTION:
//
//   - a new gap appears  → write it down, with why (or fill it)
//   - a gap gets filled  → strike it out, so the table stays true
//
// The point is not that every backend must implement everything. A no-pixel
// backend legitimately ignores scroll realization. The point is that the
// difference between "deliberately not applicable" and "nobody ever wrote it"
// must be written down rather than inferred from silence.
//
// Source text, not runtime probing: three of the four backends cannot be
// instantiated without a DOM, and the declaration is the thing under review.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = (f) => readFileSync(path.join(root, "runtime/src", f), "utf8");

const BACKENDS = ["dom", "canvas", "mac", "headless"];

// ── the table ───────────────────────────────────────────────────────────────
// `true` = implemented. A string = deliberately absent, and the reason why.
// Anything absent WITHOUT a reason is a defect this test exists to surface.

const NOT_APPLICABLE = "headless renders nothing: scroll and clip realization have no surface to act on, and an absent optional member is already exactly the no-op this backend wants (its own header's claim that tsc keeps it complete holds for the 31 REQUIRED members — optionality is precisely the hole)";

const TABLE = {
  setIgnoreClip: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  setScroll:  { dom: true, canvas: true, mac: true, headless: true },
  setScrollX: { dom: true, canvas: true, mac: true, headless: true },

  // FILLED 2026-08-05. The realization is the `ignoresClip` shape one property
  // over: a pinned child hosts on the scroller's OWN layer instead of the content
  // layer that translates. gate.mjs measured the close — `ignorescroll` went
  // 1.18% → 0.01% differing, 1.17% → 0% structural, i.e. exactly the hole the
  // baseline note had sized. It pins against the DIRECT parent's scroll on every
  // backend: the view decides (View.$pinsToFrame) and pushes false for a node
  // nested deeper, so no backend pins what the hit walk does not.
  setIgnoreScroll: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // `y = end` on a view pinned to the page (2026-10-23): the browser anchors it
  // to the window's edge itself (CSS bottom: 0), so it does not lag the toolbar
  setEndAnchor: {
    dom: true,
    canvas: "deliberate — the canvas paints the frame itself, every frame, from the same position the hit walk uses; there is no browser chrome between them to lag",
    mac: "deliberate — the Mac host's window has no retractable chrome; the written position is the edge",
    headless: NOT_APPLICABLE,
  },
  // `direction` (2026-10-23): the base direction of a view's text and fields,
  // inherited by what it holds. The DOM sets `dir`, which its descendants inherit.
  setDirection: {
    dom: true,
    canvas: "deliberate — the canvas has no inherited text direction; a Text's own run carries it in its text style (TextStyle.direction, resolved up the tree by the Text)",
    mac: true,
    headless: NOT_APPLICABLE,
  },
  // ── the compositing seam (compositing.md, 2026-08-06) ────────────────────

  setBlend: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // `imageRendering` (2026-10-11): how a subtree's images and drawings resample when
  // shown at another size — `pixelated` keeps pixel art sharp under a scale.
  setScaling: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // The Mac arm FILLED 2026-08-06, same day, phase 4 — NOT with the planned
  // NSVisualEffectView: an AppKit subview always draws above the whole CALayer
  // tree (the RichOverlay lesson), so the material would have painted over the
  // frosted panel's own children. Built instead as the plan's recorded
  // fallback — CALayer.render(in:) sampling + CIGaussianBlur/CIColorControls
  // in encoded sRGB, landed as a masked layer under the node's fill — held to
  // the per-program perceptual baseline exactly as §4.3 intended.
  setBackdrop: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  setImageTint: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // The filter tier (graphics-pass.md §1, 2026-09-12): the view's own painted
  // subtree through one filter vocabulary — DOM `filter:`, canvas an offscreen
  // group landed through ctx.filter (fallback pyramid on WebKit), Mac
  // `layer.filters` (Core Image on the node's own layer — which macOS 26 still
  // honours, unlike backgroundFilters) plus the layer's own shadow.
  setFilter: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // The soft mask (graphics-pass.md §2): DOM mask-image (a gradient, or an
  // Image/draw() stencil's bitmap), canvas destination-in over the group
  // layer (any stencil), Mac layer.mask (a gradient layer, or the stencil's
  // subtree rendered per commit).
  setMask: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },

  // `View.padding` (2026-09-19). The ORIGIN SHIFT does not come through here:
  // view.ts adds the parent's leading inset to each child's own setX/setY, so
  // every backend's paint, hit walk and compositor honour the content box
  // without a line of new code. What this member carries is the TRAILING
  // inset, which only a scroller can show — a padded scroller must stop the
  // full bottom (right) inset past its last child. DOM sets the element's own
  // CSS padding (border-box, so the size is unchanged, and the scrollable
  // overflow area is expanded by the end-side padding); canvas and mac fold it
  // into the extents they compute themselves.
  setPadding: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // A padded scroller's content extent (view.ts syncPaddedRange): the DOM's
  // absolutely placed children leave the end padding out of the browser's
  // scroll range, so the runtime hands the extent over and the DOM sizes a
  // strut to it. Canvas and mac compute the extent themselves, trailing inset
  // included (scene-walk.ts contentExtentOf), so there is nothing to hand them.
  setContentExtent: {
    dom: true,
    canvas: "computes the scroller's extent itself, trailing inset included (scene-walk.ts contentExtentOf)",
    mac: "computes the scroller's extent itself, trailing inset included (scene-walk.ts contentExtentOf)",
    headless: NOT_APPLICABLE,
  },
  // One affine matrix at the seam (graphics-pass.md §5) — scale, per-axis
  // scale, skew, rotation about the pivot. Backends that take it never see
  // setScale/setRotation; the pair stays for one that does not.
  setTransform: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // The third dimension (§6): DOM rotateX/rotateY/translateZ + the parent's
  // perspective; canvas the group layer projected in strips; Mac a
  // CATransform3D with the eye folded in per child.
  setTransform3D: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  setPerspective: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // Where a contain/cover fit sits (§4): object-position / the placement
  // arithmetic / the fit rect or contentsRect.
  setImageAlign: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // A picture drawn in nine parts (`imageSlice`, a theme piece's bitmap: its corners kept, its
  // edges and middle stretched): border-image / the nine draws / contentsCenter.
  setImageSlice: { dom: true, canvas: true, mac: true, headless: true },

  // ── the transform seam (compositing.md Part II, 2026-08-06) ──────────────

  setRotation: {
    dom: "takes the one matrix (setTransform): the engine sends it nothing else", canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },

  setPageExtent: {
    // Closed 2026-08-19 (found 2026-07-31): realizeSize is the DOM's
    // applyRootSize — an EMBEDDED app root's realized box grows to the page
    // extent along its declared scroll axis (model frame untouched), so the
    // island both has a scroll range and has real content under it (a range
    // alone left the revealed region bare host — "scrolling birds in a
    // desktop window goes black"). Top level nothing grows; the page itself
    // is the scroller there.
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },

  // ── the scroll process (scroll-anchor.ts) ────────────────────────────────

  userScrollByTouch: {
    dom: true,
    canvas: "deliberate — the canvas host moves its scroller itself, so an anchor correction mid-gesture never fights the browser; absent means 'correct at once'",
    mac: "deliberate — the Mac host moves its scroller itself (host-owned offsets, native momentum as deltas), so corrections land in the same frame",
    headless: NOT_APPLICABLE,
  },
  scrollbarHeld: {
    dom: true,
    canvas: true,
    mac: true,
    headless: NOT_APPLICABLE,
  },
  setScrollbar: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },

  // ── the windowed-collection seam (added with materialization) ────────────

  setRowCount: {
    dom: true,
    canvas: "GAP — the canvas backend paints; it publishes no accessibility tree at all, so there is no object to carry a windowed collection's LOGICAL row count. Assistive technology over a canvas app is its own unbuilt story; this member is one symptom, not the disease",
    mac: "NOT A GAP — the row counts ride the semantic tree (rowCount, rowIndex), not this call (Accessibility.swift)",
    headless: NOT_APPLICABLE,
  },
  // What a view is to assistive technology, as the web spells it
  // (accessibility.md §5.2): the DOM annotates its own elements. The other
  // hosts build from the semantic tree instead (the canvas a DOM mirror, the
  // Mac NSAccessibility elements), so for them this call is not the seam.
  setSemantics: {
    dom: true,
    canvas: "GAP (phase 6, not yet built) — the canvas has no element per view to annotate; it will realize the semantic tree as a hidden DOM mirror built from the tree's diff, not through this call",
    mac: "NOT A GAP — the Mac takes the semantic tree itself (engine/mac-semantics.ts) and keeps an NSAccessibility element per node (Accessibility.swift); it never takes ARIA attributes",
    headless: NOT_APPLICABLE,
  },
  setLanguage: {
    dom: true,
    canvas: "GAP (phase 6, with its accessibility mirror) — nothing on a canvas page reads a language until the mirror exists; the mirror will carry it",
    mac: "NOT A GAP — the language rides the semantic tree (engine/mac-semantics.ts), on every element of the program that says one",
    headless: NOT_APPLICABLE,
  },
  setRowIndex: {
    dom: true,
    canvas: "GAP — same absence as setRowCount: no accessibility tree, so a row cannot report its logical position within the collection",
    mac: "NOT A GAP — as setRowCount: a row's place rides the semantic tree",
    headless: NOT_APPLICABLE,
  },
  // FILLED 2026-08-05. The native extent is COMPUTED (contentExtent walks the
  // children) rather than measured off a layout box, so the logical extent lands
  // as a floor on that computation — the same statement the DOM's strut makes,
  // without inventing a child to carry it. Setting it also pushes a fresh
  // SCROLLPOS at the owning scroller, because the extent only crosses the bridge
  // on a scroll and a windowed list may be dragged by the bar before it is ever
  // scrolled.
  setVirtualExtent: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // ADDED 2026-08-26 — the DOM half of the adaptive draw cache. The composed
  // scale a drawing is seen at, delivered AT REST by the view's visibility feed
  // (the apparentScale fact); a backend that holds a drawing as pixels
  // re-rasterizes at that density. Optional because two of three renderers own
  // no resolution to correct.
  setRasterScale: {
    dom: true,
    canvas: "replays the recording under the live transform, so a scaled drawing is exact at every scale with no raster to redo — the memo's own scale key handles the cached case (stretch grace, canvas-backend.ts)",
    mac: true,
    headless: NOT_APPLICABLE,
  },
  setSelectableRegion: {
    dom: true,
    canvas: "native text selection is a DOM affordance — the canvas walk has no selection to anchor (selection phase 2, 2026-08-06)",
    mac: "the host's selection story rides its native TextEngine; a region surface awaits that design (native-host.md)",
    headless: NOT_APPLICABLE,
  },
  // mac: built 2026-09-10 with the scroll arc — re-homing in the model tree
  // (an INSERT under the scroller's content layer), so the host's own
  // translate carries the traveler; the scroll process is the host's there.
  travelWith: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  isTraveling: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  setRichWidth: {
    dom: true,
    canvas: "deliberate — canvas does not use the native rich-text path at all (its setRichContent returns -1, which is the signal for 'lay the runs out yourself'), so RichText re-flows through its own manual layout on every width change. There is no host box to re-size, and nothing to skip",
    // FILLED 2026-08-05 — `RichOverlay.adoptWidth`. The host already held the
    // laid-out state, so the width-only path carries NO blocks across the bridge:
    // it re-sizes the text container and the rastered band and redraws. The Swift
    // side had the same fast path inside richLayout already (same JSON, new width,
    // nothing wraps); this is that adoption reachable without the JSON.
    mac: true,
    headless: NOT_APPLICABLE,
  },
  setRichClamp: {
    // FILLED 2026-09-13 (the truncation round). maxLines on a FLOW, not on a
    // single Text: the host holds the laid-out prose, so only the host can say
    // where line N ends and hang the ellipsis there. DOM reaches for
    // -webkit-line-clamp on the flow host (it clamps ACROSS the block children,
    // which is the whole point); Mac sets the text container's
    // maximumNumberOfLines with .byTruncatingTail and re-measures. Both return
    // the clamped height, because the caller's box has to shrink with it.
    dom: true,
    canvas: "deliberate — canvas has no host to clamp: it splits the runs into single-line Text views itself, so the line budget is spent MODEL-side while it lays them out (rich-views.ts's BUDGET), and the ellipsis is written into the last kept run. Same feature, other half of the seam — a host call here would have nothing to call",
    mac: true,
    headless: NOT_APPLICABLE,
  },
  richMetrics: {
    // FILLED 2026-09-26 (the document flow). The rich text's two claimed facts —
    // its first baseline and its widest line — read off the layout the renderer
    // made, so the DOM build needs none of the manual flow to know them.
    dom: true,
    canvas: "deliberate — canvas has no host flow: the manual flow lays the runs out, and the same pass reports the baseline and the widest line",
    mac: true,
    headless: NOT_APPLICABLE,
  },

  // ── the linking seam (location.md §0, 2026-08-05) ────────────────────────

  setLink: {
    dom: true,
    canvas: "deliberate — no elements, so no native <a> to realize: a linked view on canvas still follows (the input walk owns routing), still takes focus and Enter (focus.ts), and still shows the pointer cursor (HitTarget.cursor). What it lacks is the browser-native contract — status-bar preview, ⌘-click, copy-link — which only a real anchor can give; part of canvas's larger unbuilt AT story",
    mac: "NOT A GAP — a linked view is an AXLink in the semantic tree, followed through the program; there is no address bar or drag of a link to carry",
    headless: NOT_APPLICABLE,
  },
  hasNativeLink: {
    dom: true,
    canvas: "deliberate — no anchor (setLink's row), so the answer is always no: a linked view follows every click, modified or not. Emulating the browser's modified clicks (a new tab, a window) is planned, issue #42",
    mac: "deliberate — no anchor, as canvas: the view follows every click",
    headless: NOT_APPLICABLE,
  },
  scrollToY: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  reassertScroll: {
    dom: true,
    canvas: "deliberate — the canvas keeps its own offset and needs no layout to take a request, so one asked of a detached tree already landed",
    mac: "deliberate — the Mac host keeps its own offset as the canvas does; a request asked before the window is up already holds",
    headless: NOT_APPLICABLE,
  },
  scrollToX: {
    dom: true,
    canvas: true,   // built 2026-08-29 — the Files browser's column strip found the gap live (see canvas-backend setScrollX)
    mac: true,
    headless: NOT_APPLICABLE,
  },
  // The caret/selection write half (TextInput.select, GH #22, 2026-08-30): DOM
  // setSelectionRange, the canvas overlay (same element), mac EDITSEL → the
  // editable overlay's setSelectedRange.
  setSelection: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // The caret's read by point (TextInput.offsetAt, 2026-12-13): where a press would put the caret,
  // the platform's caret-at-point on the field's own element — DOM and the canvas overlay (the same
  // element). The Mac answers -1 until its editable overlay is asked (its row says so).
  textOffsetAt: {
    dom: true, canvas: true,
    mac: "not yet: the editable overlay is an NSTextField the host owns, and no op asks it for a character index — offsetAt answers -1 there, as documented",
    headless: NOT_APPLICABLE,
  },
  // ── the motion build's seam (2026-12-08; on the engine 2026-12-14) ──────────
  // scrollSnap's resting points: dom (CSS snapping on markers), canvas (the coast) and the Mac (the host carries it there)
  setScrollSnap: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // the color a scroller's bar stands on: a light or a dark bar is picked by it
  setScrollGround: {
    dom: true, canvas: true,
    mac: "not yet: the host draws every bar in one translucent black (Scrollbars.swift), faint on a dark ground",
    headless: NOT_APPLICABLE,
  },
  // `pullY`: how far a finger pulls a pane past its top — dom (a bounce's offset, or the finger's
  // travel where the browser does not bounce) and canvas (its own overscroll)
  setPull: {
    dom: true, canvas: true,
    mac: "deliberate — `pullY` is a finger's pull, and a Mac has no touch screen: it reads 0 there, as in a browser driven by a trackpad",
    headless: NOT_APPLICABLE,
  },
  // `scrollBehavior`: a plan the platform runs as the pane scrolls — dom (scroll-driven animations)
  // and canvas (drawn from the plan at paint); where a surface runs none, the program's own values draw it
  setScrollPlan: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  // a view that stays at a pane's edge paints above the pane's other content
  setOnTop: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },

  // a change judged after it landed, corrected as one undoable edit (editing-values.md §7)
  applyEditableText: {
    dom: true, canvas: true, mac: true,
    headless: NOT_APPLICABLE,
  },
  watchVisibility: {
    dom: "the engine computes the facts (engine/visibility.ts, the kernel's walk), and what of an embedded box the host page shows comes from the page's own observer over the box (engine/page.ts boxSeen)",
    canvas: "NOT A GAP — deliberate division of labor (2026-08-19): the runtime computes the visibility facts itself off the ancestor walk (view.ts, the generic feed — exact for everything the language expresses) wherever the backend lacks PAGE context. The backend member exists for backends that can see what the app cannot (a host page's scroll/transform over an embedded box) — on canvas that composition (root-element IO ∩ the walk) is the recorded follow-on for the embedded-canvas case",
    mac: "NOT A GAP — same runtime-computed feed, and on mac it is exact (an app fills its window; there is no host page). A native feed from the hidden-raster cull would only be an optimization",
    headless: "runtime-computed too — visibility facts settle headlessly, which is what lets unit tests pin them",
  },

  refreshVisibility: {
    // The watch's pull half (the sprung-camera fix, 2026-08-20): an
    // IntersectionObserver reports CROSSINGS, not levels, so when the
    // runtime's tracked ancestor walk knows the answer moved (a world scaling
    // over a fully visible box — no threshold crossed, no entry) it re-asks
    // the instrument via unobserve+observe, which always reports an initial
    // intersection. Only meaningful where a watch exists at all — the
    // runtime-computed feed on the other three backends delivers levels by
    // construction and has nothing to refresh.
    dom: "NOT A GAP — no watchVisibility to refresh: the engine's feed (see watchVisibility)",
    canvas: "NOT A GAP — no watchVisibility to refresh; the generic feed is level-valued by construction (see watchVisibility)",
    mac: "NOT A GAP — same: the runtime-computed feed re-derives on every tracked change",
    headless: "NOT A GAP — same",
  },
};

// ── what the sources actually say ───────────────────────────────────────────

/** Every optional member of the Surface interface — the seam's silent-failure
 *  surface, read from the interface itself so the list cannot go stale. */
function optionalSurfaceMembers() {
  const text = src("backend.ts");
  const start = text.indexOf("export interface Surface");
  assert.ok(start > 0, "found the Surface interface");
  const body = text.slice(start, text.indexOf("\n}", start));
  return [...body.matchAll(/^ {2}([a-zA-Z][a-zA-Z0-9]*)\?\(/gm)].map((m) => m[1]);
}

/** Does this backend's source declare a method with that name? */
// (the DOM's is one renderer, engine/dom-renderer.ts, over the features dom-backend.ts keeps)
const sourcesOf = (backend) => backend === "dom" ? src("dom-backend.ts") + src("engine/dom-renderer.ts") : src(`${backend}-backend.ts`);
function implemented(backend, member) {
  return new RegExp(`(^|\\s)${member}\\s*\\(`, "m").test(sourcesOf(backend));
}

// ── the gate ────────────────────────────────────────────────────────────────

const members = optionalSurfaceMembers();

await test("the seam's optional members are all accounted for in the table", () => {
  assert.ok(members.length > 0, "parsed the interface");
  const missing = members.filter((m) => TABLE[m] === undefined);
  assert.deepEqual(missing, [],
    `Surface gained optional member(s) with no conformance row. Optional means every\n` +
    `    call site uses \`?.\`, so a backend omitting one fails silently and forever —\n` +
    `    add a row to test/seam.test.mjs saying which backends implement it, and why\n` +
    `    any that do not are deliberate.`);
  const extra = Object.keys(TABLE).filter((m) => !members.includes(m));
  assert.deepEqual(extra, [],
    "the table names members that are no longer optional on Surface — strike them out");
});

for (const member of members) {
  const row = TABLE[member] ?? {};
  await test(`seam: ${member} — the table matches every backend`, () => {
    for (const backend of BACKENDS) {
      const declared = row[backend];
      const real = implemented(backend, member);
      if (declared === true) {
        assert.equal(real, true,
          `${backend}-backend.ts no longer implements ${member}, but the table says it does.\n` +
          `    Either it regressed, or the table is stale.`);
      } else {
        assert.equal(real, false,
          `${backend}-backend.ts now IMPLEMENTS ${member} — the table records it as absent:\n` +
          `      "${String(declared).slice(0, 100)}…"\n` +
          `    Good news; strike the gap out of test/seam.test.mjs.`);
        assert.equal(typeof declared, "string",
          `${backend}-backend.ts does not implement ${member} and the table gives no reason.\n` +
          `    An unexplained absence is exactly the silent failure this file exists to catch:\n` +
          `    say whether it is not applicable or not yet written.`);
      }
    }
  });
}

// The count is load-bearing enough to state out loud: it is the size of the
// seam's silent-failure surface, and it should move deliberately.
//
// 7 → 12 (2026-08-01, the materialization merge): windowed collections added
// five optional members at once — setRowCount / setRowIndex (a windowed row's
// LOGICAL position, for assistive technology), setVirtualExtent (the scroll
// range spans the whole collection, not just what is materialized),
// travelWith (surface re-homing for chrome that rides or escapes a scroller)
// and setRichWidth (adopt a width without re-flowing). Each is optional for
// the same reason the original seven are: a backend without it degrades to a
// defined fallback rather than failing to compile. Each therefore also carries
// its own row above, which is the price of that optionality.
//
// 12 → 13 (2026-08-03): isTraveling, the READ half of travelWith. View.raise()
// was re-seating a traveled surface under its model parent — dragging the focus
// ring out of the scroller it rides while its coordinates still read that
// scroller's content space, so the first Tab of a session painted the ring a
// scroller-origin above its target. Raise now asks before it moves.
// 13 → 14 (2026-08-05, the linking merge — location.md §0): setLink — a
// linked view's REAL <a> overlay, the native affordances; routing never
// depends on it, so a backend without it degrades to follow-only. (The same
// merge added `deferredRichMeasure`, an optional data PROPERTY the method
// scan here does not count: absent = synchronous rich measurement, which is
// what keeps headless reveals first-call while DOM reveals hold for the
// ResizeObserver.)
// 15 → 16 (2026-08-06, compositing phase 2 — compositing.md §5.0): setBlend,
// the view-tier compositing operator. Optional for the ignoreScroll reason —
// backends adopt independently — and rowed from day one so an absence is a
// declaration, never an inference; the blendview probe is the pixel half
// (a backend that ignores setBlend renders visibly flat-wrong there).
// 16 → 17 (2026-08-06, compositing phase 3): setBackdrop, the frost. Same
// contract as setBlend, and its Mac row is the declared shape of the plan
// itself: the web pair lands first, the native NSVisualEffectView realization
// is phase 4, and this row is where that gap is said out loud until then.
// 17 → 18 (2026-08-06, compositing phase 5): setImageTint — the one-mask-
// asset idiom (Image.tint, compositing.md §3.4), a compositing operation at
// the bitmap: color from the slot, shape from the bitmap's alpha, on all
// three painting backends from day one.
// 18 → 19 (2026-08-06, Part II): setRotation — the painted rotation, riding
// scale's pivot (the runtime pushes setScale alongside it, so a backend
// keeps one composed transform). Optional so backends adopt independently;
// the rotated probe scene is the pixel half, and the hit walk's inverse is
// interaction.ts's, shared, so input honesty never depends on this row.
await test("the size of the silent-failure surface is stated, not drifting", () => {
  const total = [...src("backend.ts").matchAll(/^ {2}[a-zA-Z][a-zA-Z0-9]*\??\(/gm)].length;
  assert.equal(members.length, 51,   // +setScrollGround (2026-12-27): the ground a scroll bar stands on; +setScrollSnap, setPull, setScrollPlan, setOnTop (the motion build, 2026-12-14); +setImageSlice (2026-12-19): imageSlice, a picture drawn in nine parts — all three implement
                                     // +textOffsetAt (2026-12-13): the caret's read by point, TextInput.offsetAt — dom and canvas; mac answers -1
                                     // +hasNativeLink (2026-12-02): a real anchor is in place, so a modified click is the browser's and the view does not follow (issue #42) — dom only
                                     // +reassertScroll (2026-11-06): requests a detached tree's scrollers could not take, put back once it is in the document — dom only
                                     // +applyEditableText (2026-11-05): a correction admit made after a change landed — all three implement
                                     // +setScrollbar (2026-10-25): hideScrollbars, a scroller that draws no bars
                                     // +setEndAnchor (2026-10-23): a page-pinned view at the window's end edge, held there by the browser
                                     // +setDirection (2026-10-23): the base direction of a view's text, `direction = rightToLeft`
                                     // +setSemantics, +setLanguage (2026-10-18): a view's ARIA on its own element; an app's language (accessibility.md)
                                // +setScaling (2026-10-11): a subtree's resampling, `imageRendering = pixelated`
                                     // +scrollbarHeld (2026-10-02): a held thumb maps the pointer onto the range, so a windowed list holds its range still   // +userScrollByTouch (2026-09-30): a browser-driven scroll says a finger holds it, so anchoring waits   // +richMetrics (2026-09-26, the document flow): baseline + widest off the renderer's layout — DOM reports, canvas/mac use the manual flow's arithmetic
                                     // +setPadding (2026-09-19, padding moves to the view): the TRAILING inset a padded scroller must still show — the origin shift rides the children's own setX/setY and needs no row
                                     // +setRichClamp (2026-09-13, the truncation round): maxLines on a flow — DOM/mac clamp in the host, canvas spends the budget model-side
                                     // +setFilter/setMask/setTransform/setTransform3D/setPerspective/setImageAlign (2026-09-12, the graphics pass) — all three implement
                                     // +setSelection (2026-08-30): the caret write half, TextInput.select — all three implement
                                     // +setRasterScale (2026-08-26): the at-rest composed scale, for a backend that holds pixels — DOM implements, canvas/mac replay/describe
                                     // +refreshVisibility (2026-08-20): the watch's pull half — DOM-only, the sprung-camera fix
    `Surface's optional-member count changed (${members.length} of ~${total}). That is the ` +
    `set of capabilities a backend can omit in total silence — update the number here ` +
    `deliberately, with the row that justifies it.`);
});

summarize("seam");
