# Data-path performance — running findings log

Working notes; the report is written from these. Numbers: Chrome for Testing, headless,
unthrottled, production builds (declarec / vite build), median of N fresh-page runs.

## Benchmarks built (bench/cases)

- jfb — the js-framework-benchmark keyed table (create, replace, update, select, swap,
  remove, create 10k, append, clear; memory). Declare, React 19, Svelte 5, Solid, Vue 3, vanilla.
- live — 50×10 numbers, 100 rewritten per frame (dbmon-like). Declare (primitive array and
  record variants), React, Svelte, Solid.
- filter — 5,000 people, filter-as-you-type, sort. Declare, React, Svelte, Solid.

## F1. Construction cost per view is ~35–40× React (JFB create 1k: 382 vs 10.6 ms script)

Profile (create 1k, 6,000 views): kernel + runtime steps 124 ms, runtime upkeep 98 (text
styles handed to the page ×6,006 = 68 ms), rules 89, binding rules 82, attaching 58,
building 29. Text measured 9,002× for 3,000 texts, though every label has a fixed width.
Function-level: attribute getter (attributes.ts:475) 28 ms self, refreshTouchAction 26
(rewrites style.touchAction per element), DomSurface ctor 16, providedRead 13, insertChild
11, installMethods 8.7 (methods bound per instance), compileBody 5 (expression compile
during row creation?), featureTags/runDirection/setTextStyle ~15.

## F2. Memory per view ~25× React; kernel arena never reuses what it outgrows

JFB 1k rows: JS heap 34 MB (React 2.6); 10k: 303 MB (React 13.1). Heap snapshot per row
(5 views): ~29 Constraint, ~97 Cell, ~120 Object, ~89 closures, 5 DomSurface, ~330 strings.
DOM: 8 elements per row (others 4).
Kernel (WASM): ~76 cells and ~90 edges per view (every class's numeric slots get a block
cell whether used or not). Arena reserved: 66 MB at boot (empty app!), 79 MB at 1k, 623 MB
at 10k — tables double at half full, and old arenas are abandoned (WASM memory can't
shrink, and the freed space is not reused).

## F3. Hover chain re-walks everything after any geometry change

interaction.ts: GEOMETRY is one global cell; markGeometry() invalidates every view's cached
reach (geoGen++). The hover-chain constraint (Constraint.chain → chainAt → walkHit →
reachOf) then recomputes reach for every view on its path — for a list, all rows. Measured:
JFB remove-one-row: 20 of 35 ms settle; live grid (records): 147 of 470 ms. Runs while the
pointer rests.

## F4. Replication over primitives rebuilds on every value change

`c[]: number` with `set(["rows", r, "c", k], v)`: identity of a primitive is its value, so
the instance is discarded and a new one built (GridCell view, DOM element, constraints).
live grid: 14.9 ms script/frame, 9 frames >20 ms in 3 s. As records ({ v }): 3.0 ms/frame,
no drops. (React 0.47, Solid 0.79, Svelte 0.95.)

## F5. Re-link of a replicated block is O(N²) in the model and touches every DOM node

replicate.ts reconcile, on any change: $removeChild for every old instance (indexOf +
splice each) then $insertChild for every new (splice each) — O(N²) array shifting; then
DomSurface.insertChild for every row, which ran querySelectorAll over the row's subtree
BEFORE its "already in place" early return. PROTOTYPED: Node.$relinkRange (one pass, one
notification) + early return first. JFB 1k: small (remove 40.9→39.9, clear 45.5→41.1) —
not the dominant cost at 1k; filter 5k: (to measure).

## F6. Deep writes wake replicators

A field write wakes every ancestor slot's cell on its path (design: a binding reading
`:item` as an object sees deep change). Replicators read their array's slot, so each deep
field write wakes the enclosing replicators → reconcile runs with no structural change
(live grid: reconcile 55 ms of 470).

## F7. Text measurement

Text with a fixed width is still measured (height; and width for the measured-height
path); fontString/effectiveFamily recomputed per measure (live grid ~40 ms of 470).

## Results so far

JFB (script ms, median of 5): create1k vanilla 4.5 · Solid 5.5 · Svelte 7.7 · Vue 6.2 · React
10.6 · Declare 382; replace1k 2.8/5.1/9.0/6.4/12.4/341; update10th 0.5/0.8/1.6/1.5/1.8/9.4;
select 0.2/0.5/1.6/0.8/1.9/10.0; swap 0.3/0.8/1.2/1.4/5.4/34.7; remove 0.3/0.8/1.4/2.2/2.8/41.7;
create10k total ms 178/194/195/194/326/4319; append1k 1.7/4.4/5.1/5.2/8.3/352; clear1k
1.3/1.8/3.5/3.0/4.0/38.8. Heap 1k MB 0.9/2.1/2.2/2.3/2.6/34.0; 10k 2.1/13.0/12.2/12.5/13.1/302.9.
Bundle (gz JS) vanilla 1 · Solid 5 · Svelte 16 · Vue 27 · React 70 · Declare 154 KB.

live (per frame): Solid script 0.79 · Svelte 0.95 · React 0.47 · Declare 14.86 (primitives),
3.01 (records).

filter 5k: boot 130/138/147/1686 ms (Solid/Svelte/React/Declare); heap 5.5/7.9/7.4/134 MB;
elements 25k/25k/25k/45k; keystrokes 23/12/3/3/3 · 24/14/3/3/3 · 25/17/3/3/3 · 40/247/8/8/8;
sort 109/114/132/752 ms (script 16/21/45/582).

## F8. Content size is re-measured by walking every child

`contentHeight`/`contentWidth` (View.$extentOf) use the layout's reported run length when
there is one, else $drawnExtentOf: every child's bounds() through the attribute getter.
The library SimpleLayout reported nothing when no child flexes or shrinks — the common
list — and the unaligned, unflexed SimpleLayout does not run place() at all: the kernel
lays it natively and reports nothing. Readers: scroll anchoring, the padded-range rule,
auto-extent. Chat (append one message a frame to 500): 648 of 1,076 ms settle in
$drawnExtentOf. PROTOTYPED P3: SimpleLayout reports where its run ends; the native stack
answers from its last visible child (O(1), guarded by the child list as installed and no
child outside the run); $extentOf keeps the drawn measure's own-content and windowed
extent terms. Chat 6.99 → 5.41 ms script/frame.

## F9. A padded scroller measures its cross axis for nothing

view.ts syncPaddedRange: the padded-range rule read contentWidth AND contentHeight; a
`scrolls = y` pane hides x (overflow-x: hidden), so the width walk was pure cost.
PROTOTYPED P4: read only the scrolling axes. Chat 5.41 → 4.62.

## F10. The native stack is rebuilt on every child-list change

layout.ts: a kernel stack's words name its children's blocks, so any child added or
removed retires it ($retireNative) and re-installs it at the settle's close — O(N) claims
per append — and content-size reads in between fall back to the full walk (3 per append
in chat). Opportunity: let the kernel extend/splice a stack's word list (an append is one
word), or keep the last reported length valid across the retirement.

## F11. Teardown is per view, all the way down

Filter keystroke 2 (5,000 → ~1,000 rows): $teardown 175 of 215 ms settle — DOM
element.remove() for every view (a row's 5 elements, when removing its root would do),
freeCells one cell at a time, disposeBindings, retire/focus bookkeeping per view.
Opportunity: a subtree that is going away removes only its root's element; free a
view's block and bindings in bulk; skip per-view focus checks when focus is not inside.

## F12. Selection is O(rows)

JFB select: 10 ms script for 1k rows (Solid 0.5 with createSelector): every row's
`fill = { app.selected == :id ? … }` re-runs when `selected` changes. Opportunity (compiler,
no language change): recognize `<shared> == <row-local>` in a row constraint and index the
readers by the row-local value, waking only the old and new selected rows (Solid's
createSelector, done automatically).

## F13. Replication reconciles the whole list for any change (O(N) per append/remove)

match() allocates a node + path array per record on every run; reconcile pools every
instance, re-points every cursor, re-links every child, checks every DOM node.
PROTOTYPED P5: prefix/suffix trim by identity — a pure insertion or removal at one place
builds/retires only its run and re-points only the shifted suffix; everything else takes
the general path. (Materialization differ + unit pass.)

## F14. Plain arrays

Today a view replicates only over a Dataset (`datapath` names a place in data). An array
attribute (`rows: Row[]`) can be shown by wrapping it in a derived Dataset
(`contents = { { items: app.rows } }`), but a row's write is REFUSED there ("made by that
computation, not taken from a source") — so plain arrays are display-only.
(Probe: bench/probe/plain2.declare.) Design options in the report.

## Prototypes in this copy (all behind the same semantics)

P1 Node.$relinkRange + insertChild's early return before its subtree query (replicate.ts,
node.ts, dom-backend.ts). P2 per-path reach invalidation (interaction.ts, view.ts). P3
content length from layouts (simplelayout.declare, layout.ts, view.ts). P4 padded range on
scrolling axes only (view.ts). P5 precise replication edits (replicate.ts, node.ts).
Test status after P1–P4: unit 566, materialization 50, kernel-layout 3, kernel-extent 5,
layout-claims 27, layout-facts 27, layout-padding 42, scroll-clip 2, scroll-loop 10,
scroll-reach 8, transform-layout 2, hit-3d 11, tracker 15, drag-edge-scroll 7,
runtime-parity 2 — all passing. After P5: materialization 50, unit 566, tracker 15.

## Research notes (state of the practice)

- js-framework-benchmark (krausest): the de facto comparison; Solid ≈ 1.1× vanilla, Svelte 5
  ≈ 1.2×, React 19 ≈ 1.8× (secondary reports, 2026). Our JFB port reproduces that ordering.
- Fine-grained reactivity won the ecosystem: Solid signals, Svelte 5 runes ($state deep
  proxies, $state.raw for replaced data), Vue 3.6 alien-signals + Vapor (no VDOM), Angular
  signals. React keeps VDOM + React Compiler (auto-memo) + concurrent rendering
  (useDeferredValue keeps typing responsive while a filtered list renders — only with memo).
- Keyed list reconciliation: every framework diffs with prefix/suffix trimming + LIS
  (minimum DOM moves); Solid's createSelector gives O(1) selection; mapArray reuses mapped
  rows for unchanged items.
- Apple: SwiftUI Observation (@Observable, iOS 17) tracks property access per instance and
  re-evaluates only bodies that read a changed property — the same model as Declare's cells,
  without the per-view cost; List/LazyVStack are lazy; identity is explicit (Identifiable/id).
  UIKit diffable data sources store identifiers, not models; iOS 15 made un-animated
  snapshots apply only differences (before, a full reloadData) and added reconfigureItems
  (update a cell in place) and cell prefetching. Core Data: faulting + fetchBatchSize
  (NSFetchedResultsController) — though field reports say batching often fails under
  SwiftUI's @FetchRequest; SwiftData has no faulting, and @Query with 100k rows freezes —
  the remedy is predicates/paging/a small list model.
- Android: RecyclerView + DiffUtil; Compose LazyColumn with stable keys and stable/skippable
  parameters; Paging 3 for data over the wire.
- Data loading: request waterfalls ("the biggest footgun" — TanStack Query), structural
  sharing to keep references stable, normalized caches (Relay/Apollo; not in TanStack
  Query), and the local-first turn: Linear's sync engine, Replicache → Zero (partial sync of
  the rows a query needs into a ~100 MB local cache), SQLite in the browser via WASM.

## Plain arrays — what it would take (design notes)

Today: `datapath` names a place in a Dataset; a Dataset tags every container it adopts
(TAGS: where it lives) and hands tracked readers proxies (region cells per container/key).
An attribute array (`rows: Row[]`) has none of that: reading `app.rows` tracks one cell —
the attribute — so a row cannot follow a field of its record, and a write into a record
announces nothing.

Options, from least to most change:

A. **An implicit dataset behind a container-typed attribute (no language change).**
   When `datapath = { … }` resolves to a plain container that no dataset holds, the runtime
   adopts it into a private Dataset owned by the attribute (a "cursor root"), keyed by the
   attribute; rows bind and write as anywhere. The way back: a write through it mutates the
   record in place (adoption does not copy a root's records) and changes the attribute's
   cell, so `{ app.rows.filter(…) }` readers wake; assigning the attribute a new array
   re-adopts, and identity (`id`) reconciliation keeps the rows. Cost: tagging on adoption
   (lazy tags would make it pay-per-use, see below). Removes the navSource idiom
   (docs-model §6, "cursor roots"), and makes `contents = { { items: app.rows } }` writable
   for records that are the attribute's own.

B. **Arrays and records in attributes are data (the Svelte 5 / Vue model).** A container
   assigned to an attribute is held as data: tracked reads go through the same per-key
   cells as a Dataset's, writes into it (`app.rows[3].title = "x"` in a handler) notify
   per field, `push`/`splice` notify structurally. This is the most convenient form — plain
   arrays everywhere — but it changes what `=` into an object means (today: mutation
   in place is invisible; the docs say "a new array, not a push"), so it is a semantic
   change and belongs on the language list.

C. **Convenience only:** `Dataset [ of = { app.rows } ]` or `datapath = :app.rows[]`-style
   sugar that writes back (a derived dataset whose source is an attribute, with the
   attribute as its home) — narrower than A, same mechanism.

Recommendation: A (it is the runtime half of the "updatable projections"/"cursor roots"
topics already on the books), plus lazy tagging so that adopting a big plain array is
O(1) until a path is read. B on the language list for discussion.

## Lazy adoption (data side)

Dataset adoption walks the whole value (tagTree: a Tag object per container, eagerly).
100k records: most of the virtualized list's boot difference (104 vs 39–46 ms). Opportunity:
tag on first path read/write (a container's tag derived from its parent's when first
reached), as cells already are (pay-per-use). Same semantics; the 1M-row boot noted in
materialization.md ("dominated by data adoption") is the same cost.

## Language-level opportunities (listed separately, for discussion)

L1. Record-valued attributes are data (option B above): convenience; a semantic change
    to `=` on containers.
L2. A keyed selection read: today `app.selected == :id` costs O(rows) per change unless the
    compiler recognizes it (F12, no language change). A declared form — e.g. a
    `selected: Selection` attribute with `isSelected(:id)` — would make the O(1) path
    explicit for cases the pattern match cannot see (sets, multi-selection).
L3. Per-instance state declared `cold`/lazy, or classes declaring which attributes they
    animate — would let the kernel allocate cells per use rather than per class layout.
    Prefer the runtime doing this unasked (pay-per-use blocks), so likely not needed.
L4. Bulk verbs on datasets: `append(path, records)`, `replaceAll`, `patch(record, fields)` —
    an append of 1,000 today is `set(path, [...old, ...new])`, which re-tags the whole
    array and makes the replicator diff all of it. (Also on the data-model list as
    identity-based verbs.)

## Round 1 (prototypes P1–P5 vs main's toolchain, script ms)

JFB remove 42.2→25.8 · swap 36.2→19.0 · update 9.4→4.0 · clear 43.2→32.4 · append 341→322 ·
create/select unchanged. live (records) 2.69→2.04/frame; live (primitives) 13.6→11.6. chat
7.11→3.58/frame. filter sort 572→186; 2nd keystroke 247→226. tree expandAll 562 (React 12,
Solid 40, Svelte 51); collapseAll 64→55 (React 5). sheet bump 5.4→3.8 (others 0.9–2.3).
form keystroke parity (1.1–1.2 vs 0.8–1.1); virtual list unchanged (smooth).

## Later prototypes

P6 kernel growth copies with memory.copy (kernel.c copy() was a byte loop; build with
-mbulk-memory): create1k 368→327 (−11%), create10k 3669→3369, filter boot 1670→1491, tree
expandAll 570→498. kernel-conformance 26/26, kernel-growth 3/3.
P7 teardown leaves descendants' elements inside the subtree root's (one DOM removal):
small — 2nd keystroke 226→215, clear/collapse unchanged. Teardown cost is JS bookkeeping:
$teardown self, freeCells (copies non-default values out so a dead view still answers),
disposeBindings.
P8 lazy constraint/compile labels: no measurable effect (create1k 327→322, memory same).
Recorded as tried; not recommended.

## F15. What one view costs (bench/cases/perview, 5,000 of a kind)

View 24.6 µs, 2.1 KB, 1 element · Text 60.9 µs, 6.2 KB, 2 elements · Control 71.0 µs,
7.1 KB, 1 element. (React JFB: ~2.5 µs and ~0.6 KB per element.)
Bare View: 15 Objects, 4 property arrays, 1 DomSurface (317 B, 61 instance fields), 25 strings,
17 heap numbers. Control adds: 34 closures (methods installed per instance), 6 Constraints,
26 Cells, a 7-record keyBindings array rebuilt per instance by a read-free `{ }`.
Opportunities: read-free `{ }` → class constant (compiler); methods on a per-class
prototype (class-body methods' classroot is the instance); derived attributes built on
first read (most of a resting Control's are read rarely); DomSurface's rare fields into a
lazy side record; Text as one element.

## W. Worker threads — where they could help (no semantic or language change)

Measured: where the main thread goes when 1,000 rows are built (444 ms busy, by bundle
module, bench/harness/bymodule.mjs): browser internals 22%; dom-backend (Declare's DOM
writes, incl. the DOM calls it makes) 16%; everything else — attributes 15%, view 11%,
reactive 5%, instantiate 5%, kernel 3%, bind, interaction, measure, text, layout, data… —
about 60%, none of which needs the DOM. GC 4%.

W1. **The runtime in a worker; a DOM applier on the main thread.** Declare already does
this twice: render=gpu runs the whole runtime in a worker (gpu/worker.ts) with the page a
thin shell that relays input and holds the real text fields, and the Mac host runs the
runtime on its own thread with the applier on the UI thread. For the DOM renderer: the
DomSurface calls become an op stream applied once per flush on the main thread; under a
big build the main thread keeps ~40% of today's work (the DOM's own), so input, native
scrolling, CSS animation and other islands stay responsive; on a multicore device the next
settle overlaps the browser's style/layout/paint of the last. Why Declare can and React
cannot: Declare owns layout and measures text itself (no synchronous layout reads),
gesture claims are declarative (touch-action), scrolling is platform-owned with reported
facts and requests (already asynchronous in the model), key bindings are declarative
records (mirrorable for a synchronous preventDefault), text fields and focus are real DOM
already handled the gpu way. What stays on the main thread: islands (DOMIsland), rich text
laid out by the DOM (already measured asynchronously), the accessibility tree (DOM).
Points to settle: platform calls that need the person's activation (clipboard, opening a
window, fullscreen, audio unlock) — run on the main thread inside the transient-activation
window as the worker answers; fonts loaded in both (as gpu does); the extra hop (~0.1–1 ms).
With the kernel's tables in a SharedArrayBuffer (needs cross-origin isolation — a service
worker can add COOP/COEP on a static host), the applier reads dirty geometry straight from
the table, as the Mac applier does (kernel.md Phase D/F), instead of copying it into ops.

W2. **Text measured in a worker (separable, smaller).** OffscreenCanvas measureText in a
worker: 100,000 labels in 237 ms (main thread 242 ms; identical widths), parallelizable over
workers. Uses: (a) a virtualized list gets EXACT row heights for every record shortly after
its data arrives — the ledger stops estimating, which removes the estimate-then-correct
apparatus behind the perceptual contract (no leaps, exact ends, exact thumb); (b) build-ahead:
widths for rows about to be built are ready in the cache. Same widths (same font engine; the
worker loads the program's fonts as the gpu worker does).

W3. **Raster in a worker on the DOM backend.** raster-worker.ts already rasters draw()
recordings to OffscreenCanvas for the canvas backend's promotions; the DOM backend's
per-view canvases (DomSurface.rasterize) still raster on the main thread. Heavy drawings
(charts, sparklines, marketmap tiles) could come back as ImageBitmaps (bitmaprenderer).

W4. **Data off the main thread.** A big payload's fetch, JSON parse and schema validation
(and the pre-computation of tags/indices for lazy adoption) in a worker. Caveat: structured
clone back costs about what JSON.parse does, so the win is for validation/transform-heavy
payloads and for indices (search, sort keys) built ahead and used synchronously later.
A derived dataset's recompute cannot go async without changing what a settle means — keep it
synchronous; precomputed indices make it cheap instead.

W5. **Teardown and freeing at idle (not a worker).** Disposing bindings is immediate (a dead
view must stop reacting) but freeing blocks, copying out last values (freeCells) and DOM
removal of detached subtrees can run in idle time (requestIdleCallback), off the settle.

W6. **Already off-thread:** the in-page compiler (compile-worker.js), the dev server's
toolchain worker, image decode (createImageBitmap), the gpu renderer's runtime and compositor.

## K. A smarter kernel — what it could own (no semantic change)

The kernel today (kernel.md "as built"): cells, rules, dynamic edges, the settle; numeric
slots in per-instance blocks; EXPR bytecode for pure-numeric bodies; native visibility,
auto-extent and the unaligned stack layout; `:field` data cells via a bridge rule per
(view, field). Its open roadmap: Phase B (the compiler emits class templates — slot layouts,
edge lists, bodies by id), Phase E (rows stamped from templates), Phase F (appliers read the
table). Stamping alone measured 8–15% of boot (2026-11-19) — because the JS side of each view
stayed. The comparative numbers here say the remaining gap is per view and mostly JS-side,
so the direction that pays is one that removes JS objects per view, not only kernel rows:

K1. **Class templates in the kernel (Phase B+E).** A class's rules, code and dependency edges
exist once; an instance is a block base plus a template id. A cell's dependents are the
template's dependents at the same base — no per-instance edges (~90 per view, 2.2 KB), rule
records or code words (~49 per row). Construction stops registering rules one by one
(binding rules: 82 of ~380 ms at create 1k).
K2. **Thin views.** A row whose bindings are all kernel-native (EXPR, data cells, native layout)
and whose surface the applier drives from the table needs no JS View objects at all until JS
asks for one (a handler runs, a JS body reads it, the Inspector looks) — then the object is
made on demand over the existing block. This is where React-class per-row costs come from:
today a resting Control carries 34 closures, 6 Constraints and 26 Cells.
K3. **Cells per use.** A block per class layout gives every view ~76 cells whether used or not;
the compiler knows, per program, which slots any rule reads or writes (kernel.md's open
item: "the compiler sizes them per program"); the rest answer from class defaults.
K4. **Data in the kernel.** Schema-typed datasets as columns (numbers as f64, strings interned,
records as row ids): `:field` reads become table loads without a bridge rule per (view, field)
or a JS Cell per (record, key); tagging is implicit (a record's place is its row); identity
is the id column. On top of that, natively: filter/sort/slice of a derived dataset with
simple predicates; replication's reconcile (prefix/suffix trim + longest increasing
subsequence over the id column); the selection index (`<shared> == :id` wakes two rows).
K5. **Geometry questions natively.** Hit testing / reach (geometry is already in the table),
content extent and the stack's run end (F8, F10: splice a stack's word list instead of
re-installing it), single-line text height (font size × line height, no measure).
K6. **Memory hygiene.** Start small (66 MB reserved by an empty app today), reuse outgrown
arenas, copy with memory.copy (P6, done).
K1–K4 compound with W1: with the runtime in a worker and the tables shared, the main thread
applies what the kernel says changed, reading it straight from the table.

## Verified: the earlier stamping / template work (transcript bd868aed, 2026-11-19)

"Stamping rows from templates (kernel Phase E) — one-hour probe": built only the Phase-B
half — per-class memoized facts (hasSlot, defaultIsLive), per-site bind plans (PathWalk),
instance-relative edges (readIsPlainCell), lazy body labels. Boot −1 to −2% (calendar
51.9→50.8, tracker 132.2→131.1, weather 66.9→63.5 noisy); tracker filter unchanged 16.1 ms.
Binding analysis ≈10% of boot → 8–15% ceiling. Conclusion: the remaining cost is per-instance
JS objects/calls (literal writes, a Constraint per rule, kernel registration); needs
constructNode/installBatch restructured + a kernel_stamp ABI — NOT built. Phase F spike:
Declare's DOM writes replayed ≈ 1/10 of its frame script; geometry applied from the table cut
writes 15–28% but no time (most geometry from JS rules); anchorEnds fix −20%. My P8 (lazy
labels) repeated part of the probe: same null result.
So K1/K2 = the unbuilt expensive half of Phases E/F; present them as a rewrite decision,
backed by the comparative per-view numbers, not as new.

## Per-view prototype (a): methods on the class — WITHDRAWN (fails 5 unit tests)

Methods are extraction-safe by contract (`afterSettle(app.showNewest)` passes one unbound; unit:
"class methods and handlers: per-instance, extraction-safe"), so a prototype method that
reads `this` breaks it. Reverted; unit 566/0 again. Possible with care: bind lazily on first
access (saves only untouched methods) — collides with runtimeMember's method/field test.
Measurement before withdrawal:

A class-body method with no `super` (classroot = the instance) goes once on the class's
prototype instead of a closure per instance; use-site methods and `super` users unchanged.
5,000 Controls, 3 runs each vs main's build: heap 7.12 → 6.52 KB/control (−8%; the copy before
this change measured 7.10); closures 170,650 → 120,630 (34 → 24 per control). Build time not
separable from P6 (85–91 → 70–75 µs with all prototypes). Remaining per Control: 6 Constraints
(+ their compute/apply closures), 26 Cells, ~1.25 KB property arrays.
(b) read-free `{ }` as class constants: not prototyped — a `{ }` owns its slot (assignment
refused) where a literal does not, so it needs an owner marker without a rule; and
keyBindings composes across class layers on its own path.

## S. Startup (empty JFB app; bench/harness/startup.mjs)

First paint: vanilla/Solid/Svelte/React 32–36 ms, Vue 28–32, Declare 68. Main thread busy:
others 24–28 ms, Declare 54. CPU ×4: first paint Solid 68 · React 100 · Declare 220.
Declare's own boot script is small (7.1 ms vs React 11.2); the rest is V8 compiling a 483 KB
bundle on the main thread (V8.CompileCode 17 ms + ParseFunction 6, lazily, as functions first
run) and module evaluation. React's bundle: 226 KB raw.
PROTOTYPED S1: Chrome's explicit compile hint (`//# allFunctionsCalledOnLoad` as the bundle's
first line — compile eagerly on a background thread while streaming): main thread busy
54.9 → 39.4 ms (−28%); CPU ×4: busy 220 → 151 (−31%), first paint 220 → 164 (−25%).
One line in declarec's output; inert elsewhere. (A larger lever: bundle size — the slimming
work — and splitting what boot needs from what it does not.)

## Kernel start size (tried, reverted; LOW PRIORITY per DT — 66 MB is reserved, resident not measured)

DEFAULT_CAPS at 1/16 (cells 64K…): empty app's reserved kernel memory 66 MB → 4.4 MB; 1k 79 →
73; 10k unchanged. But create10k script 3,369 → 3,970 ms (+18%): growth takes fresh memory
each time. Growing ×4 instead of ×2 was worse (4,187). Reverted. The fix that would get both:
reuse outgrown arenas (the kernel leaves its old tables behind) so growth stops taking fresh
memory; then start small.

## W1 measured: the page thread's share in worker mode (bench/harness/worker-sim)

Record every DOM op Declare makes in an interaction (recorder.js, installed before the page),
replay the stream in a page with no Declare, delivered from a real worker by postMessage.
Replays verified identical (element count + text). Page-thread busy, ms, median of 3:
create 1k 374 → 33 (−91%) · tree expand all 570 → 46 (−92%) · clear 1k 30 → 5 (−83%) ·
sort 5,000 366 → 183 (−50%, browser-bound) · swap 38 → 30 · update 10th 6.2 → 4.6.
Op streams: create 1k = 26,000 ops / 561 KB JSON; tree expand = 37,260 / 795 KB.
End to end is not faster (the worker does Declare's work first).

## Coins (real app; from the Coins session, declare-profile --native, cold load, 207 coins)

One stall: the catalog settle, 359 ms (was 399): 4,253 views, 18,154 rule runs, 2,219
layouts, 5,558 text measurements (~6 per Text), 34 replications; browser share ~9 ms.
Phases: rules 122 · binding rules 81 · kernel/runtime steps 65 · attaching 38.5 · upkeep 36 ·
building 15. Data cheap (map 2–3 ms; derived datasets 8.7). Tile SimpleLayout ×754 for 64 tiles.
Images wait 194–378 ms for the main thread (network ~1 ms). Helped: `exists` for hidden parts
(605 → 458 ms Declare). Steady state never a cost. Its suggestion: progressive build — a
settle is atomic, so that is a semantic question; the existing opt-in `virtualize` extended
to wrapping grids is the semantics-preserving form.
DT rulings this round: motion cannot go to the compositor (language-level binding); a large
upfront kernel allocation is fine — per-view overhead is the memory concern.

## W1, what a person would notice (worker-sim/frames.mjs: per-frame record + replay)

Per frame, today (one thread) → worker mode: worker ≈ Declare's script less the apply; page =
replay of that frame's ops from a worker (head + styles included; canvas drawing calls NOT
recorded, so drawing-heavy pages are understated on the page side).
Market Map scrub (real mouse drag of the day slider, prod build): 14.3–14.8 → worker 9.3–9.8 /
page 1.7–1.9 → critical path −35%, headroom ×1.2 → ×1.8 (+50%).
Chat: 4.86 → 3.35 / 2.75 (+47%). Live grid: 3.52 → 1.49 / 2.66 (+34%).
One-off builds: wall clock unchanged; Declare-handled input still waits for the worker's
settle; native scroll already compositor-side; Coins' images are created by the build itself,
so they don't come sooner (an earlier claim of mine, corrected). Startup slightly worse.
Verdict: worth it for frame rate in continuous interaction (~1.5× where Declare's script
dominates); not a fix for construction.

## 2026-12-05 — the creation gap, decomposed

Warm (official-JFB-style, 5 warm-ups), script ms: create1k React 4.6 · Solid 5.7 · Declare 284–303
(62×; warm-up helps React more, so the gap is per-view cost, not compile). update10th at parity.
Profile (warm, production, by module): Declare JS ≈ 260 ms: dom-backend 68 · attributes 58 ·
view 36 · kernel 21 · layout 13 · interaction 12 · instantiate 12 · text 11 · reactive 7 · …
Flat: no function > 25 ms self.

RULE CENSUS (census.mjs, itemized): 29,042 rule runs for 1,000 rows; 83% gave the answer another
instance of the same rule already gave. Only `text` and `text = :label` vary (7%). Text style:
6,000 runs, 2 distinct answers. Heights, truncated, centerY, Control's state, the row layout: 1.

STAMP FLOOR (stamp-floor.mjs): cloning Declare's own row DOM ×1000 (8 elements a row), setting two
texts and the offset: script 11.5 ms.

Tried this round, kept (safe, small): lazy labels on the remaining 13 Constraints (nodeLabel was
~11 ms/1k rows), featureTags shared empty result, insertChild leaf path (no subtree queries for a
childless element; no focus care for a detached one), touch-action written only on change.
Tried and reverted: queued first runs (runSoon) for Text sizes, the text-style push, native
layout, and all first runs of a fresh instance. Text.height went 4000 → 2000 runs, but the
row layout went 1000 → 2000: the kernel pulls a queued rule on read (kernel_run → pull), so a
deferral is undone by any eager reader. One-run-per-rule needs the whole instance's first runs
ordered — a construction protocol, i.e. a class plan, not a flag.

Background tabs (hidden.mjs, headful Chrome): a dedicated worker runs at full speed hidden
(timers ~100/s, CPU unthrottled over 15 s); page rAF 0; a frozen page freezes its workers.
A worker runtime must take its frame clock from the page. Safari: not measured (ask first).

## Text measurement drill-down (2026-12-05)

Real canvas measurements in create1k: 2 (0.3 ms). The memo answers the rest (17,144 hits). The
profiler's "text measured ×N" counts runs of "(measured)" RULES (each Text's width/height/truncated
plus auto-extents) — a REPORTING BUG: it reads as measurements. Fix the label ("size rules run").
Around the memo, per 1,000 rows: fontString 27,000 calls, fontMetrics 14,000, wraps 4,000,
provided reads 114,014 (95% memo hits, 20,002 walks).

Bugs found and fixed (copy; 19 suites, 1,051 tests pass):
1. TWO LIVE STYLE RULES PER TEXT. Text.$flush runs at attach (deferred-DOM stand-in) and again at
   $comeIn; each made a new textStyle Constraint and never disposed the first. Every face change
   ran both and pushed twice. Now one rule; a re-flush hands the last record to the new surface.
   textStyle runs 6,006 → 3,006; 52 → 17 ms (itemized).
2. GLOBAL PROVIDED-MEMO FLUSH PER CONTROL. Every Control provides `selectable`, a new name on it;
   provideWrite bumped PROVIDE_GEN, invalidating every memo in the app (1,000×/create). Now a node
   not yet attached clears only its subtree's memos; a live node still bumps (a subtree clear on a
   live container cost the form 0.5 ms a keystroke — measured, then scoped).
3. DOUBLE SIZE AND LAYOUT RUNS (build order). A row attaches before it finishes; Text bound its
   size rules (two paths: $attach and View.$attachSelf → $bindExtent) and pushed style + text at
   attach, before the author's `text = :label` landed; layouts (native and the JS pass) ran at
   install before their children's sizes. finish-defer.ts holds that work inside an unfinished
   instance and runs it at finish, same settle. Text.height 4,000 → 2,000; row layout 1 run.
4. evalDefault's cycle guard: WeakMap + Set per default evaluation (114k/create) → a plain stack,
   searched only past 64 levels; same error, same message.
Totals (itemized profile): 29,500 → 24,500 rule runs; 477 → ~420 ms.

Measured (script ms; main → before drill-down → after):
create1k warm 287 → 269 → 244 · create1k 368 → 313 → 291 · replace warm 325 → 312 → 272 ·
create10k 3,715 → 2,688 → 2,436 · append1k 347 → 286 → 259 · tree expandAll 557 → 482 → 430 ·
filter boot 1,645 → 1,507 → 1,423 ms · live grid/frame 13.7 → 11.2 → 9.9 · form keystroke 1.18 → 1.20.
Not yet: TextLabel.y = center runs twice; fontString per call (cache on the style values);
first-read walks per fresh node (seed from the parent's memo); App.pageExtent 5 ms a run.

## 2026-12-06 — provided memo worth; the State/provided refusal

Memo A/B (dev build, __declareNoProvidedMemo, 7 runs): create1k warm 247 vs 260 ms without
(memo saves ~5%); replace 327 vs 344; update10th 3.4 vs 2.9 (noise level). Not self-defeating
after the scoped-flush fix; small either way. Provided machinery total (providedRead + evalDefault
with callees) ≈ 17 ms of ~244 → an array-backed provider index could save at most ~7% of create.
State setting a provided value (`State [ fontWeight = "bold" ]` on a container): refused by
check.ts stateProvidedMessage — "the override engine drives the view's own slots only". An ENGINE
limit, not a design rule: docs/system-design/style.md says a state override on a prevailing slot
"provides (re-roots) while active and its lift restores whatever stood before". I told DT it was
deliberate design; that was wrong. Language/engine item, DT's call.

## 2026-12-06 — small items done

- Profiler: "text measured ×N" counted size-rule runs. Now two lines: "size rules run ×N" and
  "text measured ×N" (the measurer's real misses per turn, counts.measures). create1k: 7,002 / 2.
  docs/operational/profile.md updated. profile tests 10/10.
- TextLabel `y = center` ran twice: a RULE SWAP. `y = center` binds before TextLabel's class-body
  `centerY = { … }` in the same batch, so it went to the kernel as the box middle; then centerY
  landed and setCenterMovedHook disposed it and installed + ran the JS form. installBatchNow now
  looks ahead (as it does for transforms): a view whose centerX/centerY binds in the batch takes the
  JS form from the start. Also: alignRule's label was eager (declareName per view) — now lazy.
- Holds also cover construction (finish-defer beginInstance/openInstance): class-body rules bound
  during construct wait with the rest. Rule runs for create1k: 29,500 → 23,506 overall.
- fontString: 16 ms of a 245 ms warm create, 20,000 calls; the cost is its ~8 tracked attribute
  reads. A correct cache needs a per-Text rule (an untracked cached value breaks reactivity); its
  bind cost ≈ its saving. NOT DONE, on purpose.
- HARNESS: replace1kWarm measured one fixed iteration (the 7th create) and aliased with major GC
  (one build took the GC in the 7th, the other in the 6th: a false +44 ms "regression"). Now the
  median of a 7-create series in one page. Series: holds on ~270, off ~283.
- 23 suites, 1,165 tests pass (+ profile 10/10).

## Motion and layout benchmarks (2026-12-06)

Three cases where Declare's model (layout and motion in its runtime) was expected to do well,
against React 19 with motion 12.43 (framer-motion) `layout` animations — the standard React
answer. bench/cases/{reorder,resize,expand}/{declare,react}, data in bench/shared/motion.js,
look in bench/shared/motion.css (React) and stated alike in the .declare. Harness
bench/harness/motion.mjs (`--runs`, `--cpu`, `--shots <dir>`, `--dump`). Declare built with
main's toolchain (declare-base). Median of 5 fresh pages, headless Chrome, under the bench lock.

- **reorder** — 500 rows (3 texts), Reorder flips id order ↔ by amount; every row glides
  400 ms. Declare: a 4-line TweenLayout (`place()` = `y: i * 32`) over a derived dataset.
  React: `motion.div layout` per row, ease `easeInOut` 0.4 s. (Declare's TweenLayout eases with
  its fixed `laszloBoth` curve; React's easeInOut is the nearest — the trajectories differ a
  little, frame counts are comparable.)
- **expand** — 50 rows of 56 px in a full-window pane; a press grows one row to the pane's
  height with its top at the pane's top, the others slide out above and below; press again
  closes. Declare: a TweenLayout reading `app.open`. React: `layout` per row, content
  `layout="position"` (so text isn't stretched), the list shifted by a margin.
- **resize** — sidebar, header, 60 cards (wrapping text) in equal columns of ≥200 px, a list of
  30 wrapping items. Declare: SimpleLayouts and a WrappingLayout whose cells flex with a 200
  minimum. React: plain CSS flex + `grid auto-fill minmax(200px, 1fr)` — the browser does the
  layout. Driver: the app runs in a same-origin iframe the host widens/narrows every frame
  (1280 → 700 → 1280 px, cosine, 3 s); the width is set in a task *between* frames with the
  host's layout forced, so the app sees a resize at the start of the frame, as with a dragged
  window. "stale" = frames whose painted list was not where that frame's width puts it.

Click → motion = from the click event's timestamp to the first frame that shows the tracked
element moved. Press → rest = main-thread time from mousedown to the last moved frame.

### reorder (500 rows)

| | declare-base 1× | react 1× | declare-base 4× CPU | react 4× CPU |
|---|---|---|---|---|
| click → motion | 53.9 ms | 51.4 ms | 155.7 ms | 155.6 ms |
| motion frames / length | 23 / 367 ms | 24 / 383 ms | **7** / 250 ms | 19 / 317 ms |
| interval p50 / p95 | 16.7 / 16.7 | 16.7 / 16.7 | 33.3 / 50.0 | 16.7 / 33.2 |
| frames > 20 ms | 0 | 0 | 7 | 1 |
| press → rest: script / style / layout / paint | 85.5 / 24.0 / 12.6 / 63.7 | 63.3 / 16.0 / 5.0 / 15.5 | 122.8 / 44.4 / 27.4 / 96.9 | 187.8 / 43.8 / 18.0 / 46.7 |
| per motion frame: script / style / layout / paint | 3.43 / 0.79 / 0.32 / 2.51 | 1.23 / 0.49 / 0.03 / 0.58 | 12.1 / 2.8 / 1.2 / 8.8 | 4.5 / 1.3 / 0.0 / 1.9 |

**React wins.** Equal latency, but each motion frame costs Declare ~3× the script and ~4× the
paint. At 4× CPU Declare's glide shows 7 frames, React's 19.

Where Declare's time goes (declare-profile, reorder.declare): the click's turn 24 ms (replication
reorder 8.8 ms; 3 × 500 Text.text rules re-evaluated, none changed, ~4 ms; Glide.place 0.6).
Each motion frame is one turn: 499 `Glide[].y` rules (~1 ms) plus **"the runtime's upkeep"
3–4 ms** — writing 500 rows' geometry to the DOM. Declare moves a row by its `top` (absolute
positioning: `position:absolute; top: 652.561px`), so every frame re-lays-out and re-paints
the rows; motion moves rows by `transform: translate3d`, which the compositor takes with no
layout and little paint. The DOM is also bigger (3,519 elements vs 2,011: a Text is its own
element). So the gap is the DOM backend's choice of geometry property and per-view upkeep, not
the TweenLayout arithmetic.

### expand (50 rows → one fills the pane, and back)

| | declare-base open | react open | declare-base close | react close |
|---|---|---|---|---|
| 1×: click → motion | 19.3 ms | 11.8 ms | 5.2 ms | 23.4 ms |
| 1×: frames > 20 ms (of 24) | 0 | 0 | 0 | 0 |
| 1×: press → rest script / style / layout / paint | 8.2 / 3.7 / 1.2 / 11.3 | 23.5 / 2.1 / 0.2 / 6.2 | 11.2 / 6.9 / 2.3 / 19.9 | 12.7 / 1.7 / 0.3 / 6.0 |
| 1×: per motion frame script / paint | 0.51 / 0.46 | 0.85 / 0.24 | 0.53 / 0.81 | 0.32 / 0.23 |
| 4×: click → motion | 49.9 ms | 59.6 ms | 10.3 ms | 27.0 ms |
| 4×: frames > 20 ms | 0 | 0 | 0 | 0 |
| 4×: press → rest script / paint | 19.6 / 34.8 | 67.5 / 16.7 | 15.5 / 35.7 | 36.2 / 17.4 |

**Roughly even; both smooth at 4×.** Declare spends less script (open: 8 vs 24 ms at 1×, 20
vs 68 at 4×) and starts the close sooner; React spends less in style/paint (transforms again:
Declare re-sizes the opening row and moves 50 rows by `top`/`height` each frame). Neither
drops a frame. Visually equal (shots below); motion's scale-correction keeps the text upright,
which needed `layout="position"` on the content — Declare needed nothing for it.

### resize (dashboard, 1280 → 700 → 1280 px over 3 s)

| | declare-base 1× | react 1× | declare-base 4× CPU | react 4× CPU |
|---|---|---|---|---|
| frames shown (3 s) | 181 | 181 | **147** | 181 |
| interval p50 / p95 / max | 16.7 / 16.7 / 16.8 | 16.7 / 16.8 / 16.8 | 16.7 / 33.4 / 50.0 | 16.7 / 16.7 / 16.8 |
| frames > 20 ms | 0 | 0 | 33 | 0 |
| stale frames | 0 | 0 | 0 | 0 |
| per frame: script / style / layout / paint | 3.37 / 0.26 / 0.69 / 1.03 | 0.20 / 0.03 / 0.76 / 1.33 | 11.45 / 0.90 / 2.25 / 3.52 | 0.29 / 0.04 / 1.62 / 3.14 |

**React (CSS) wins.** Declare keeps up at 1× — its layout lands in the same frame as the
width, never a frame behind — but costs ~3.4 ms of script a frame where the browser's own
flex/grid layout costs ~0.8 ms in all (and Declare's browser layout is no cheaper, 0.69 vs
0.76, though it positions absolutely). At 4× CPU Declare drops 33 frames.

Where Declare's time goes (declare-profile, one width change ≈ 5–9 ms profiled): 121 Text
heights re-measured (~2 ms; ~50 change), WrappingLayout's arrangement run twice and
StatCard.width ×120 for 60 cards (the cells are sized in two passes), ~130 layouts, then
rules ~3.5 ms, runtime upkeep (DOM writes) 1.5–3.5 ms, kernel 1.5–2 ms.

### What is unfair or uncertain

- motion's `layout` needs every moving row to re-render: a `memo`ized row did not animate at
  all (it jumped), so the React reorder rows are not memoized (a known motion gotcha). The
  expand rows are memoized and do animate (the list's margin moves them).
- Easing differs (laszloBoth vs easeInOut, both 400 ms); Declare's font in these builds is the
  SanFrancisco theme stack, React's `-apple-system` — the pictures match in layout, not glyphs.
- Headless Chrome at 1× never misses a frame in any case; the 4× throttle is where the gaps
  show. Frame timing is rAF intervals, not presentation times.
- The resize driver is an iframe; the app sees `resize`, as from a window drag. Declare's
  boot listens to `resize` and a ResizeObserver; stale = 0 shows it keeps up within the frame.
- Profiles are declare-profile against this copy's runtime (another session is changing it);
  attributions only, the timed numbers are main's toolchain.

Screenshots (mid-motion and at rest): declare-cache/tmp/agent/motion/
(reorder-reorder-*-mid.png — Declare's mid-frame looks nearly empty because almost every row
is in flight from far down the 16,000 px list, which is right; expand-open-*-mid.png,
expand-close-*-mid.png, resize-*-900.png). Raw output: declare-cache/tmp/agent/motion/round2.txt,
round3.txt.

## STAMPED ROWS — first prototype (2026-12-06), runtime/src/stamp.ts

A row of a replicated class made from a PLAN recorded off one settled built row: its cell
block copied (stampBase), its element cloned (adoptStampSurface keeps the surface caches), only
its per-row rules bound (the root's own rules re-bound; a descendant's bound text → a binding
straight to the cloned text node). No children, no handlers: the first pointer arrival, focus
or press FAULTS it into the real row (Replicator.faultStamp builds it in place). A cold list
builds its first row, records the plan at the settle's close, and stamps the rest next settle.
Precise path (insert/remove) and general path (replace/reorder) both stamp.

jfb, script ms (main → stamps; React): create1k warm 278 → 30.9 (6.7) · create1k 370 → 56 (12.1) ·
replace warm 321 → 37.6 (10.0) · create10k 3,653 → 289 (163) · append 344 → 42 (8.8) ·
clear 37 → 6.8 (2.8) · select 10.4 → 9.1 · swap 19.8 → 16.4 · remove 39 → 32.5 ·
update10th 4.8 → 2.9. Heap: 1k rows 34 → 8.6 MB; 10k rows 303 → 57 MB (React 13).

CORRECTNESS. Two classes of error found by calendar's R6 baselines (auto-sized per-row text
whose siblings lay out after it; descendants reading per-row state through the row's own
attributes). Fixed by a TAINT over the built row's rules (K.deps): seeds = the record's region
cells (data.ts regionCellIds), the row's datapath/rowIndex, outputs of root per-row rules;
propagated to a fixpoint; per-row work allowed only on the root's rules and on bound texts
whose box does not change (checked per stamp: line count at the box width, else the stamp
faults); anything else per-row → the class is not stamped. Outside reads of the invariant rules
are WATCHED (watchPlan): a change faults every stamp and re-records. Also: text bodies compile
and run in the program's script scope (calendar's `shortTime(:start)`).
After the fix: ladder 9/9, verify-apps 77/77, every app pixel-identical at boot with stamps on/off.
BUT the real apps now refuse every list (birds: Tile.link per row; calendar: auto-width text;
marketmap: a per-row attribute descendants read; weather: per-row descendant data). Root-only
stamps serve only jfb-shaped rows.

NEXT: light views — every view of a stamped row is an object (class ctor + copied block +
adopted cloned element), with only its tainted rules bound; invariant rules unbound, their
values from the block; "faulting" becomes completing (binding the skipped rules on first write,
hover, focus or handler), with no DOM rebuild.

## KERNEL-FIRST PROJECTION (2026-12-07) — bench/harness/projcensus.mjs

Objects needed today (objcensus, at boot): 63–100% of views own an author JS rule body (they run
with `this` = the view), handlers on 7–28%. So on-demand objects REQUIRE rule bodies compiled
against handles, not objects.
Projected kernel (interned strings + methods, handles, data paths, provided, ?. ??, Math,
const/if/return blocks, script consts, constant records; runtime size/layout/push rules) vs
callouts (program functions/methods, array HOFs, objects/arrays built per run, locale/Date/Intl,
loops, reconcile, change hooks, handlers). Static (app bodies): 73–90% kernel (today's bytecode
37–59%). Weighted by runs in real interactions (assert scripts, R6 routes, scrolling):
sampler 97.5 · homepage 97.6 · weather 93.9 · docs 92.8 · marketmap 86.7 · birds 84.8 ·
tracker 82.3 · desktop 78.6 · todo 72.0 (Glide unmapped) · calendar 29.2 (`lerp()` 114,874 runs).
The dominant callouts are tiny PURE helpers: lerp, changeColor, fmtTemp, Stroke, Shadow,
Color.mix, Gradient.linear — inlinable or built-ins. With them, every app is ~85–98%.
DT (2026-12-07): consider JIT-ed JS over typed arrays vs a WASM interpreter — rule bodies as
generated JS functions over the kernel's arrays make program-function calls free (no boundary).

## 2026-12-07 — new tree ~/Code/declare-kernel (from main @ 7f321357 + DT's uncommitted #41 fix)
Prior work: bench/prior/declare-data.patch (every change of the lab tree), surviving.patch.
Ported only what survives the kernel-first endpoint: P6 bulk-memory kernel copy, the profiler's
"size rules run / text measured" label, declarec's DECLARE_NO_MINIFY / DECLARE_DEV_SWITCHES.
Everything else (provided memo scoping, text style single rule, holds, center look-ahead, guard,
DOM-backend micro-fixes, P1–P5/P7 code) is replaced by the endpoint's mechanisms; ideas kept.
OPEN: test/profile.test.mjs "painting is named by view" fails in this tree (frames not matched
to turns), passes in main and in the lab tree with byte-identical bundles — environment, not code.

## Kernel-first build, first steps (2026-12-07)

- POC 1 (rule executors): bytecode 0.18 µs/run, generated JS over the cell array (kernel-called
  per run) 0.24, getter closure 0.26. Rule runs are ~1% of construction. Bytecode default.
- POC 2 (strings): JS concat 2–3 ns; kernel→JS built-in + intern 115 ns; WASM concat + decode
  ~155. Built text stays JS; intern only categorical values at the edges (ids compared in bytecode).
- POC 3: sorting 5,000 rows: data system 15 of 780 ms; DOM moves + browser 560.
- Stamps generalized (light descendants, plans only from settled rows, path faulting): correct
  (ladder 9/9, 77/77) but ~0 gain in real apps (rows ~half per-row; geometry varies; a plan per
  virtualized window). Off.
- Core 1: shared template bytecode (DK_SHARED, OP LOADR + per-rule cell table; both kernels;
  conformance test). Headless build 115→107 ms.
- Core 2: per-view DOM templates on today's model (clone + gated setters + call-shape check):
  correct after two fixes (null-proto caches shared between clones; canvases don't clone), but
  create1k warm 330 vs 273 ms without — a loss. Off. The flush costs ~40 getter reads per view.
- Tree vs main, same run: create1k warm 273 vs 383 ms script (−29%), append −25%, replace −16%.
- Of ~250 ms Declare JS in a warm create: instantiate (interpretation) ~12; the rest is the object
  model (attribute getters/setters ~44, view lifecycle ~31, DOM surface layer ~65, rules/kernel…).
  NEXT: the object model itself (facades over kernel records, template values, DOM ops from cells).
