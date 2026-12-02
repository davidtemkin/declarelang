# The raster policy — how a drawing reaches pixels on each renderer

A `draw()` body records a display list; a renderer turns that list into pixels.
This document is the policy for that step: what every renderer promises, the
vocabulary they share, what each does differently and why, the engine facts
those differences answer to, and the instruments that keep all of it measured.
It describes the platform as built. Lineage is at the end, in a paragraph.

## 1. The promise

Uniform across renderers, and the part an author can rely on:

- **No author manages rasters.** Not resolution, not caching, not when a raster
  is regenerated. The obvious way to write a drawing is the fast way.
- **Content is exact at rest.** A transformed, resized, or newly-shown drawing
  may be approximate — stretched, or coarsely blurred — for at most one
  **beat**: `RASTER_GRACE_MS` = 120 ms, the same beat the visibility facts flush
  on, so the platform has one notion of "quiet for a beat". After it, exact.
  This is a tolerance the platform *states*, not a condition it detects:
  "animation is over" is undetectable in this language (a spring, a pointer
  constraint and a stream are all just writers), so the runtime declares the
  tolerance instead of guessing at motion.
- **Memory is bounded.** A raster the platform refuses is a slow frame, never
  a wrong one. A raster the platform silently blanks (Safari past its canvas
  budget, Firefox at ~130 MB) is not looked for: the readback that found it
  was a GPU sync, and in Chrome a canvas read back can move off the GPU, so
  development drew differently from production. It was removed 2026-10-29;
  the caps below are set to keep rasters within the engines' budgets.
- **Culling is invisible.** Skipping work that cannot reach the screen changes
  no pixel, ever — pinned by equality, not tolerance.

## 2. The shared vocabulary (`runtime/src/draw.ts`)

Everything here is pure over the recording, so every backend prices and
bounds the same thing:

| | what it is |
|---|---|
| `DisplayList` | `ops` (plain Canvas2D data), `bounds` (conservative union of painted extent, mapped through the recording's own CTM), `exact` (false once text, shadow or filter paints past what the recorder can bound), **`extents`** (per-op painted box, parallel to `ops`, null for anything that paints nothing) |
| text bounds | the recorder mirrors `font`/`textAlign`/`textBaseline`/`letterSpacing` and bounds a run through the shared measurer (`measure.ts`), padded for glyph overhang; with no measurer it falls back to the anchor |
| `rasterPad(list)` | the overscan a blur or shadow paints past the bounds — from the ops' own radii, clamped at 128 |
| `replayArea(list)` | covered area in recording units², **overdraw counted**, weighted per kind — `fill 1 · stroke 0.6 · shadow 4.3 · text 8.5 · gradient 30`, measured (§6); `Infinity` under a filter, which is superlinear in radius and not area-driven |
| `replay(ctx, list, clip?)` | the one interpreter every backend uses; with a clip, paint ops entirely outside it are skipped (never under `copy`, `source-in/out`, `destination-in/out/atop`, whose effect reaches past the source) |
| caps | `RASTER_MAX_DIM` 8192, `RASTER_MAX_AREA` 16.7 MP (Safari's per-canvas floor), `rasterEntryCap` 3 viewports, `rasterTotalCap` 32–96 MB — **policy in viewport units**, because the platform ceiling is unknowable from a tab (§5) |
| `canvas-filter.ts` | `ctx.filter` for engines that accept it and paint unfiltered (Safari): a calibrated three-pass box blur plus a colour matrix on a downsampled buffer, and an **approximate** resample-only path with no readback for a caller in motion |

## 3. Per renderer

The mechanism differs because the renderers do; the promise does not.

### 3.1 Canvas backend — a memo over replay

One shared `<canvas>`; every paint replays every visible recording under the
composed transform, so a drawing is exact at any scale by construction. The
memo makes the expensive ones cheap:

- **Admission**: `ops × 1 µs + weightedCoveredDevicePx × 50 µs/Mpx ≥ 1 ms`.
  The quantities are the recording's (§2); the constants are this backend's,
  measured under Chrome tracing at two mark sizes (§6). A full-viewport solid
  fill prices at ~0.1 ms and stays vectors; a full-viewport gradient wash at
  ~3 ms promotes.
- **Promotion by stability**: the same (list, scale) on two consecutive paints.
  A recording re-recorded every frame never qualifies and never pays.
- **Under a transform**: the raster's key includes the scale. A scale change
  blits the prior raster stretched for the beat and books the one exact frame
  after it (a settled scene stops compositing, so rest must schedule its own
  repaint).
- **Culling**: the vector path replays against the canvas mapped back through
  the live transform; ops outside it are skipped, byte-identically.
- **Eviction** by relevance, then value: an entry not painted last compositor
  generation is off-screen and worthless at any recency (largest first); among
  live entries, the lowest `rasterMs × hits / bytes`. A static scene does not
  advance the generation, so idling evicts nothing.
- **Discovered ceilings**: a null context or a throw halves the session budget —
  and never raises it.
- **The worker raster** (built 2026-09-10; `raster-client.ts` +
  `raster-worker.ts`): where the engine has `Worker` + `OffscreenCanvas`, a
  promoted recording's pixels are made OFF the main thread — the mac bridge
  pattern in-process. The recording is plain data by construction (draw.ts),
  so it crosses as-is; the pixels come back as a transferable `ImageBitmap`
  and become the memo entry (`drawImage` takes either). Rasterization is
  thereby ASYNCHRONOUS on canvas: the frame that promotes paints what it has —
  the prior raster of the same list scaled, or vectors — and the bitmap's
  arrival books the frame that shows it. Nothing else changes: admission,
  stability, eviction (a worker bitmap is `close()`d on release) and the
  discovered-ceiling rule are the same code paths. Fonts: the worker loads exactly the faces the page
  loaded (`font.ts noteLoadedFaces` → the `fonts` message), so text rasters
  identically; the filter probe and the fallback's scratch canvases are
  OffscreenCanvas there. DENIABLE: no worker (a Node rung, an old Safari, a
  worker that fails to construct) and the synchronous path below is exactly
  what it was; `__declareNoRasterWorker` is the A/B lever. The worker file
  rides beside the runtime — `runtime/dist/raster-worker.js` unbundled,
  `bundles/declare-raster-worker.js` from build-boot.mjs — resolved with
  `new URL(…, import.meta.url)` like the compile worker. MEASURED
  (test/raster-memo.test.mjs): the worker's bitmap is bit-identical to the
  main thread's raster.
- **Frost** (`backdrop`): samples what is beneath the view at paint time and
  redraws it through the filter. In motion — a paint within a beat of the last —
  the filter runs the approximate, readback-free path and books the exact frame
  at rest; that one readback per frosted view was the difference between p95
  48 ms and 26 ms scrolling weather on Safari (§6).

### 3.2 DOM backend — obligatory pixels

Each drawing is its own `<canvas>` element, and that canvas *is* the content.
There is no admission and nothing to evict; the policy is about density and
about not holding what cannot be seen.

- **Density**: the element's CSS box is the recording's bounds in view units
  and never changes; what changes is the device pixels behind it. The view
  arms its visibility feed on `bindDraw()` and, where the `apparentScale` fact
  lands at rest, hands the composed scale to `Surface.setRasterScale`; the
  backend re-rasterizes at that density. Stretched for the beat, exact at rest.
- **Hidden views** hold no backing store: hiding releases the canvas, the
  raster is owed, showing pays it — byte-identical across the round trip. (A
  fresh `<canvas>` is 300×150, 180 KB before anything draws; it is created 0×0.)
- **Ceilings**: the entry cap is honoured by clamping density back to dpr,
  never by refusing to draw. The ledger is `__declareDomRasterStats` (bytes,
  clamps).
- **Text-only drawings render.** They did not: `fillText` bounded to its anchor
  point, the canvas was sized to those bounds, and the glyphs were gone.
- **Size is not windowed.** The canvas covers the whole recording, however
  much of it is on screen: a drawing 20,000 px tall is one canvas that tall at
  device density (a 1,184 px wide card 20,388 px tall is a 368 MB canvas at
  2×). The ceilings above act only after the fact. A box that is only a background, rounded corners and a border needs no
  drawing: `fill`, a four-corner `cornerRadius` and a four-sided `stroke` are
  CSS on this backend (`decorate`) and never rasterize, at any size. §8 has the
  windowed raster that would close the gap for real drawings.

### 3.3 Mac host — describe first

`LayerDescribe` expresses a recording as CALayers — compound paths for fills
and strokes, gradient layers, and **shadows** on the shape layer — and the render
server rasterizes those under any transform, exact at every scale with nothing
to cache. What it cannot express (text, focal radials, filters) goes to a Core
Graphics raster, made on the runtime thread (`MacHost.drawRaster`) at the
**composed density** the visibility feed reports at rest, so it too is exact
under a view scale; main only shows the bitmap. That bitmap covers the whole
recording, as the DOM's canvas does (§3.2, §8).
Filters run through Core Image with the radius carried across unscaled; shadow
offsets are negated into CA's y-up space; conic gradients are swept without
antialiasing between tiling wedges. Per-op conformance against Chrome is 30 of
30 cells within budget (§7).

- **Frost** (`backdrop`, `Frost.swift`): SAMPLED, on by default since
  2026-09-10 — the compositor's own `backgroundFilters` renders nothing on
  macOS 26 while doubling WindowServer CPU (the file's header records the
  probe), so the host paints the floor beneath every on-screen frost into one
  canvas per frame, in paint order, and blurs on Metal. Each frost keeps its
  own snapshot crop and every crop of a frame goes up in ONE GPU submission;
  only a frost whose box overlaps an earlier frost's box takes the sequential
  path with the draw-back. Renditions of images, drawings and text are cached
  at canvas scale; the host's scroll process re-samples in the same
  transaction as its moves. Measured on weather scrolling with 13 frosts on
  screen: ~13 ms a frame for the pass, the link at ~90 Hz (from 67 with one
  submission per frost, and ~55–60 before). Unbuilt levers: one Core Image
  graph per radius via an atlas, and a cached static-floor canvas.
  `DECLARE_NO_FROST=1` opts out; `ctl froststats` splits the cost.

### 3.4 What each renderer does, side by side

| | holds a drawing as | under a transform | admission | release | ceiling |
|---|---|---|---|---|---|
| canvas | memo raster, discardable | stretch for the beat, exact at rest | measured formula | relevance → value | discovered, budget halves |
| DOM | per-view canvas, obligatory | re-raster at the at-rest composed density | none | hidden view releases | clamp density; no size window (§8) |
| mac | described layers; CG bitmap for the remainder | described: always exact; bitmap: composed density at rest | expressibility | n/a | bitmap: none; no size window (§8) |

## 4. Per engine

The renderer decides mechanism; the engine decides what that mechanism costs.
Measured (§6), and the reason "uniform" was never the goal:

| | when it rasters | where the bill lands | its cliff | `ctx.filter` | failure past budget |
|---|---|---|---|---|---|
| Chrome / Blink | eagerly, GPU, raster threads | the renderer **main thread at commit** (`LayerTreeHost::DoUpdateLayers`), proportional to what we hand it | none found — 1 ms of paint under every shape run | yes | software fallback, slow but correct |
| Safari / WebKit | deferred to first pixel read, GPU (IOSurface) | the flush | extreme overdraw only; a per-frost readback stalls the pipeline | **no** — accepted and ignored | **transparent canvases** |
| Firefox / Gecko | eagerly, CPU | frame cadence | **gradient fills** (256 marks → p50 55 ms on DOM; the canvas memo hides it at 8) | yes | blanks a DOM canvas at ~130 MB |
| iOS WebKit (Simulator) | as Safari | as Safari | strokes and text at volume, indicative | no | 889 MB canvas paints nothing |
| Core Graphics / CA | at the call, CPU (bitmap) or render server (layers) | the draw call; per-op for described kinds | **shadows through CG** (~4.7 ms per mark) — now described | Core Image | memory growth |

Engine differences are handled by **capability detection where a capability is
the question** (`ctxFilterSupported` draws and looks for bleed, because
Safari's `"filter" in ctx` is false but the assignment reads back verbatim) and
by **the shared mechanisms where cost is the question** (the memo covers
Firefox's gradient cliff without knowing Firefox exists). The constants are
Chrome-calibrated and applied everywhere; that is stated in §8.

## 5. Decisions, with their evidence

Each of these is the policy, stated as what the platform does.

**A size-dependent recording re-records on resize.** A drawing that reads
`d.w`/`d.h` is re-recorded and re-rasterized each resize step, on every
renderer. Measured on the size probe: Safari flat at 60 Hz to six times the
desktop wallpaper's load, live against a fixed reference box alike, both
renderers; Chrome 1 ms of main-thread paint either way; Firefox no dropped
frames. So the platform does not hold a stale raster across a size change, and
the reference-box authoring pattern (draw once at a fixed size, paint-scale)
buys nothing measurable — the desktop's two instances of it are workarounds for
a cost that is not there.

**A drawing is rasterized at the size it is authored, and the caps are
viewport policy.** A recording larger than the viewport gets a raster the size
of its bounds on DOM, a refused memo on canvas, a bounds-sized bitmap on mac; a
document-tall backdrop is authored viewport-sized (the homepage does). The caps
are ours, in viewport units: a ceiling measured on one machine under one set of
applications is an anecdote, and a boot-time probe costs the memory it
measures. The platform is not asked its limit; it is allowed to say when one was
hit, and the session lives under it from then on.

**Frost is approximate in motion and exact at rest** (§3.1) — the same
tolerance as a stretched raster, applied to a blur.

**Drawings stacked on drawings keep a raster each.** Considered and measured on
2026-10-31: a RUN, drawings that follow one another in paint order with nothing else
painting between them (a fill, a shadow, a border, text, an image, a field, an
embed), drawn into one canvas in the members' nearest common ancestor, each under
the transforms and box clips between that ancestor and it. Text and images inside
a `draw()` are the drawing's own operations and never break a run; a view's own
text or image does. Built as a DOM-backend prototype behind a URL flag, then
removed. Across 13 corpus programs in Chrome at dpr 2:
- **No program gained.** The programs with large runs on the Mac host (tempest:
  26–29 drawings in one run, about ten redrawn a frame; stargate: 21) declare the
  canvas renderer, so on the web they already draw into one surface.
- **The only DOM runs were small pairs, and merging them cost memory.** desktop's
  10 icon pairs: canvas bytes 24.65 → 25.38 MB. architecture's one pair: +1.25 MB,
  because its members were 256 pt apart and the shared canvas covered the gap
  between them.
- **A shared raster redraws when any member, or any container above one, changes:**
  150 redraws of desktop's static icons in five seconds, and 41 of architecture's
  pair while it was off screen.
- **Pixels were the same** with and without the merge.

The rule it would need is that merging saves pixels: the members' shared rectangle
no larger than their areas added together (tempest: 0.85 against 1.96 Mpx). Under
that rule no program in the corpus merges anything on the DOM. The runtime has no
reason to carry it: the drawing-heavy programs already choose the canvas renderer,
and DOM programs rarely stack drawings. Its size would have been about 1.5–3 KB gzip
in nearly every build, since a run cannot be found from the program's source (views
made at run time, and runs of siblings and cousins, not only nested drawings). The
Mac host's side of the question is open (§8).

**`ctx.filter` is provided where the engine lacks it**, and shipped only where a
program can reach it: the production build carries the fallback when a body sets
`d.filter` or the build targets the canvas renderer (frost needs it with no
`d.filter` anywhere), and stubs it otherwise — 1.8 KB gzip returned to programs
that never use it.

## 6. The measurements

**Cost constants**, Chrome tracing, two mark sizes, `tools/rasterfit.mjs`:

| kind | DOM: per op | DOM: per Mpx | canvas: per op | canvas: per Mpx | vs fill |
|---|---|---|---|---|---|
| fill | 1.6 µs | 0.10 ms | 0.3 µs | 0.05 ms | 1× |
| stroke | 1.6 | 0.06 | 0.8 | 0.03 | 0.6× |
| shadow | 3.0 | 0.43 | 0.7 | 0.22 | 4.3× |
| text | ~0 | 0.85 | ~0 | 0.42 | 8.5× |
| gradient | 6.1 | **3.01** | 2.6 | **1.53** | **30×** |

Op count alone had classified every one of those rows the same way; at identical
op counts, covered area separates them 205×.

**Mac host, per re-record** (`mac-host/kindsbench.mjs`, the host's own timer):
described kinds cost per op and not per pixel (fill 7 µs, gradient 19, stroke
9 — layer construction); rasterized text scales with area (79 ms at 1024 marks);
shadows through CG cost 4785 ms at 1024 marks and **13.9 ms once described**.

**Weather, scrolling, Safari canvas** (`rasterbench --app`): p95 48 ms with the
calibrated frost each frame, 29 with the approximate blur, 26 with frost off;
**26 with the frost grace** — the remaining 26 against DOM's 17 is the full
viewport repaint the canvas backend does per scroll frame (§8).

**Exact at rest**: a 1 px ring under scale 4 ramps over the same device pixels
on DOM as on canvas; the pin failed on the unchanged backend and passed with the
change. The desktop's visual states were unmoved by it (39/39).

## 7. The instruments

Nothing above is believed without one of these, and each says what it cannot see.

| instrument | measures | cannot see |
|---|---|---|
| `test/probe/drawops.declare` + `mac-host/drawconform.mjs` | per-op conformance, cell by cell, chrome-canvas as reference; the web pair is 0% on all 30 cells so a Mac divergence is the renderer | text shape (budgeted separately — Core Text ≠ Skia) |
| `tools/rasterbench.mjs` | probes or a real app (`--app`) across `chrome` (headed; `--trace` for the paint breakdown), `safari`, `webkit` (off-screen), `firefox`, `ios`; cadence, allocation, `ink`, `drive`, `filter`; `--pre` sets a lever on any engine | raster cost on any engine but Chrome |
| `tools/rasterfit.mjs` | the constants, from traced rows | — |
| `mac-host/kindsbench.mjs` | the host's raster timer per kind, through `ctl eval` | the render server's cost for described kinds |
| `mac-host/webkitprobe.swift` | WebKit with no window — allocation, ink, capability | cadence, presentation, the canvas backend, Safari's feature flags; **its canvas is software-backed** |
| `mac-host/textbounds-check.mjs`, `scaled-check.mjs` | one native fact each | — |

Levers, for an A/B rather than an argument: `__declareNoRasterMemo`,
`__declareNoCull`, `__declareForceFilterFallback`, `__declareFilterGpuOnly`,
`__declareNoFrost`, `DECLARE_NO_LAYERS`.

Traps the instruments were built to dodge, each learned by measuring something
false first: a drive that touches what it measures (a `tick` the recording
reads); a readback inside a trace window; headless Chrome rasterizing on
SwiftShader; a 1×1 readback that forces a flush only on a software canvas; a
WKWebView number labelled "Safari"; point-sampling a lattice; opaque marks that
both engines cull; Chrome under contention timing out a byte-identical capture.

## 8. Open

- **Windowed rasters for very tall drawings (DOM, Mac).** A drawing much taller
  (or wider) than the screen holds one full-size raster on these two renderers
  (§3.2), where the canvas backend already falls back to replaying straight onto
  the scene past `RASTER_MAX_DIM` (8,192 px) or its memory cap. Not built: no
  program in the corpus draws anything that tall once a decorated box uses its
  CSS-backed attributes (§3.2), and the work is real. The design, for when one
  does:
  - **Past the same cap**, the raster covers the visible part of the recording
    plus about a viewport of margin on each side, replayed with the window's
    origin at the canvas corner; the CSS box stays the recording's bounds.
  - **What is visible** comes from the view's own `visibleRect` fact, armed only
    for a drawing over the cap and pushed to the surface; a new raster happens
    when the visible part leaves the inner margin — one window-sized repaint
    every viewport or so of scrolling.
  - **Kept on the full raster**: a drawing that is a mask stencil (its users
    need the whole bitmap), and at first a drawing under a non-trivial
    transform (the window would map through it).
  - **The Mac host** takes the same window in `DrawReplay.bitmap`.
  - **No API change.** `draw()` runs and records exactly as now; only how a
    renderer turns the list into pixels changes, and the pixels on screen are
    the same. The one observable difference is a very fast scroll through a
    very tall drawing outrunning the margin for a frame. Pinned, when built, by
    pixel parity at several scroll offsets against the canvas renderer.

- **The blur residual.** The memo's "same pixels as the vectors" holds for an
  un-filtered recording; under a `blur()` filter the raster (its own padded
  canvas) and a direct replay (on the composite) sample different
  neighbourhoods at the raster's edges. MEASURED 2026-09-10 on the raster-memo
  probe (Chrome, dpr 1): 35 514 differing channels, max 52 — identical on the
  sync and worker paths, so it is the memo's. Pinned at that size in
  `test/raster-memo.test.mjs` so it cannot grow unnoticed; the fix is to
  raster the filtered recording with the composite's own margin, or to keep
  filtered recordings on the vector path.
- The canvas backend repaints the whole viewport per scroll frame (Safari p95
  26 against DOM's 17). Stacked canvases, letting the compositor blend strata,
  is the lever, reached for only if that ever misses budget.
- The constants are Chrome-calibrated; Safari and Firefox have no raster meter
  from inside a page. Firefox's gradient cost is above the shared weight and is
  covered by the memo rather than by a number.
- Mac: culling in `DrawReplay`; memory awareness (`os_proc_available_memory`).
- **Mac: a run of drawings as one layer.** The Mac host gives every drawing a layer
  of its own, so a program drawn entirely in `draw()` (tempest, stargate) is 21–29
  layers with about ten new bitmaps a frame. The host could draw a run that passes
  the area rule (§5) into one layer, with no change to the runtime: it already
  holds each drawing's recording (`DrawReplay`), and the runtime's DRAW ops stay
  per view. MEASURED 2026-10-31, and not the lever: tempest under Core Graphics
  spends 81% of the runtime thread rastering drawings (about 12 rasters a frame),
  and 70% of that raster time is the paths' shadows, 52% their Gaussian blur on
  the CPU (vImage). Setting up each bitmap is about 5%, and the main thread is
  nearly idle (50 ms in 4 s). One layer for the run draws the same paths and the
  same blurred glows, plus the members that did not change. The cost to go after
  is the blur: describe a path with a shadow as a `CAShapeLayer` with a shadow, so
  the render server draws it (a host-only widening of LayerDescribe; tempest's
  recordings are not described today), or blur on the GPU.
- The desktop's reference-box workarounds (wallpaper, dock `face`) — §5 says why
  they can go; the file is the desktop owner's.
- `prod-parity`'s settings-panel capture is load-sensitive (a fixed settle
  against a spring); run it alone.

## Lineage

A 2026-07-20 proposal framed this as JIT-style tiering — promote a hot draw to a
high-water raster and scale it. Measured on 2026-08-16, that could not work:
downscaling a raster resamples an image already antialiased against the wrong
grid, and a hot drawing is hot because it re-records every frame, which no
size-keyed cache can hit. What survived was the analysis — the dependency
graph's partition of a draw's reads into size and content — and the rule that
followed from it: exact at rest, approximate only in transit, declared rather
than detected. The canvas memo landed on 2026-08-21 under that rule; Mac
conformance, the Safari filter fallback, the cost model, culling, the DOM's
density and hidden-view policy, and described shadows followed on 2026-08-24
through 26, each on a measurement recorded in the commits.
