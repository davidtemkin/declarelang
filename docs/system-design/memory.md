# Memory: everything given back, and a program that can ask

*Design note, 2026-11-01, from DT's direction after issues #34 and #35; finalized 2026-11-26.
Status: the allocator is built (947914fe, 2026-11-01); ownership, the sweep and
`RuntimeMetrics` are built (2026-11-27). The order of work is at the end.*

## The goal

A program's memory should follow **what is live now, not what has ever existed or how long
the program has run.** A desktop app left open all day uses at five o'clock what it used at
ten past nine, plus whatever it is showing now that it wasn't then.

Two things follow:

- **Inside the block it has been given, the runtime gives everything back.** Every view,
  value, rule and expression it allocates returns to a shared pool when it goes, and
  anything later can reuse that space. The block itself may only grow. A WebAssembly memory
  cannot shrink, and most allocators keep their peak too. So the bound is the program's
  peak live size, not its age.
- **A program can ask how it is doing,** in its own terms (views, bytes, the hosted
  programs it holds), and the runtime can say when something grows on every return to the
  same state.

## Where it stood (measured 2026-11-01, on `main` after #34)

*All four leaks below were closed by 947914fe: view slot blocks come from one shared pool
keyed by length, so any class and any later program reuses them, and the code arena reuses
freed blocks by exact size up to 64 words and by power-of-two class above. The measurements
are kept as the record of why.*

Every kernel table has a free list (cells, rules, dynamic edges, views, code, constants), and
the soaks that churn *within* a program are flat. Over hundreds of cycles, calendar
navigation, tracker searches and rebuilt rows with short expressions gain nothing. Two leaks
remain, and both are design, not slips:

1. **A view's slot block is pooled per class.** When a view is torn down, its block of
   attribute cells goes to a free list for *that class* (`FREE_BLOCKS`,
   `runtime/src/attributes.ts`), never back to the kernel. Within one program a class
   recycles its own blocks, so in-app churn is flat. But no other class can ever use the
   cells, and a program built again (an island detached and reattached, a module reloaded)
   has new classes, so the old pools are orphaned for good. Building and discarding one
   small program 30 times raised the cell high-water mark by about 410 each time
   (2,099 → 14,035). 400 of every 412 were pooled blocks.
2. **Code blocks are reused only by exact length, up to 64 words** (`CODE_CLASSES`,
   `kernel/src/kernel.c`). A rule whose bytecode is longer leaks it each time the rule is
   recreated. Rows rebuilt 300 times with a 5-term numeric expression: +0 words; with 12
   terms: +21,600; with 40 terms: +72,000.

The baseline benchmark (`test/bench/alloc-bench.mjs`) found two more, at larger scale:

3. **Discarding a program leaks nearly all its view cells.** A 500-row program built and
   discarded 20 times grew the cell high-water mark by 520,080: about 26,000 per program,
   which is every row's slot block. This is leak 1 at full size, since every view class's
   pool is orphaned with its program.
4. **A list's child list leaks too, by the same limit.** Fifty rows rebuilt 400 times with
   only short rules grew the code arena by 41,600 words: exactly 104 a rebuild. The list's
   auto-extent rule keeps its children's blocks in the code arena (`extent_store`): 2 + 50
   words, held at twice that (104) so it can grow. 104 is over the 64-word limit, so the
   range is never reused once given back. Any list or layout of more than about 30 children
   leaks its list each time it re-lists. Power-of-two size classes fix this case as well.

The two leaks fixed before this (6969e0ba: record cells; #34: the structure cell) were the
same kind of thing: an allocation whose owner went away without it.

## The design

### One allocator, shared by everything

- **Cells.** A torn-down view's slot block goes back to the kernel, which keeps free blocks
  by length. Any view of any class with that many slots reuses it. View classes have few
  distinct lengths, so these lists stay short. A block is reset to its class's defaults on
  reuse, as it is today, so taking a block costs what a pool pop costs now. When a request
  finds no block of its length, adjacent free blocks are merged and the request is served
  from the result. Merging is lazy: steady churn never reaches it. The per-class pools go.
- **Code and constants.** Blocks are rounded up to a power-of-two size class, with free lists
  per class and no upper limit. Taking and giving are constant time. The waste is at most
  half a block, on long expressions only.
- **Rules, dynamic-edge nodes and views** are fixed-size records with free lists already.
  They are unchanged: ownership adds nothing to them (below).
- **The runtime's own side tables** that grow with the program (`BLOCK_BASE`/`BLOCK_VIEW`,
  the rule table `RULES`) are audited the same way: everything indexed by a freed id is
  cleared, and nothing is only ever appended.

### Every allocation has an owner

The page's first program is owner 0; every program built after it (an island's tenant, a
preview, the Inspector) is an owner of its own (`runtime/src/owners.ts`). The number is
recorded on the program's root and nowhere else. **What belongs to a program is what its
tree holds**: its views, their slot blocks, and the rules its nodes hold, each found by
walking up to its root. Nothing is tagged as it is made, so no node, rule or cell grows and
no path that makes or runs one pays for ownership. A tag on each node and rule, one integer
written once, measures at about 1% on building and discarding rows: more than the zero-cost
rule below allows.

There is no "current owner": nothing switches as rules and handlers run, so nothing on those
paths can be wrong about it either. `RuntimeMetrics`' statics report on the page; a
`RuntimeMetrics` member reports on the program whose tree it is in.

Ownership is the tree an allocation belongs to, not the program that happened to be running:
a shared service (focus, measurement) makes cells and rules lazily while some program's rule
runs, and those are the page's. So:
- **Rules** are swept after a hosted program's discard when the node they belong to is under
  that program's root, which a discarded subtree keeps. A rule with no node is never the
  sweep's.
- **Cells** are not attributed at all. A lazily made `Cell` belongs to whatever object holds
  it, often a service that outlives every program. A hosted program's memory counts its
  views, their slot blocks and its rules.
- **View slot blocks** are attributed through the view that holds each one, and swept with it.
- **Views** are counted by the report, not as they are made: it walks every program's tree,
  per program and per class. A view live in no tree (`memory.outOfTree`) is found from the
  slot blocks: a view not torn down that still holds a block the walk did not reach. A view
  that leaked before it was ever laid out holds no block and is not counted; it holds almost
  nothing either.

This gives three things:
- the invariant tests hold: *after a discard, nothing is attributed to that program*
  (`test/owners-browser.test.mjs`);
- memory per hosted program, for `RuntimeMetrics` and for #36;
- a later quota per program, if #36 needs one; it would be checked at report intervals, not
  per allocation.

## Asking: `RuntimeMetrics`

The reader's account is the guide (chapter 5, "Measuring a running program"); this is the
design behind it.

- **The name.** `RuntimeMetrics`: specific, since Declare has one global namespace, and
  expandable, since it reports more than memory and will report more again (frames, input,
  startup, failures). `Health` and `Memory` were rejected as too generic (DT, 2026-11-26).
- **One class, two roles.** A member like `Time`: `metrics: RuntimeMetrics [ tick, onAlert ]`
  with one fact, `report`, refreshed every `tick` ms while something reads it. A body service
  like `Keyboard`: `RuntimeMetrics.report()`, `RuntimeMetrics.checkpoint(name)`. Read from
  outside a program: `runtimeMetrics()` from `declare-boot.js`, and the inspect bridge.
- **A flat report, by area.** `memory`, `growth`, `graphics`, `data`, `media`, `text`,
  `failures`, and the performance areas as they are built, directly on the report; the guide
  groups them under category headings. Areas and fields are only added. `internals`, the
  runtime's own counters (kernel tables, pools, programs), can change in any release; it is
  where #35's cell counts live.
- **Two global type names.** `RuntimeReport` and `RuntimeAlert`; the areas are typed inline.
- **One event.** `alert`, with `kind` (`growth`, `longFrame`, `slowInput`, `failure`),
  `message` and `value`. Event names share one payload table across classes, and `error` is
  already payload-free elsewhere.
- **Bytes, not cells.** `memory.used` is the kernel's tables that hold the program's views,
  values, rules and expressions, each entry at its cost in the kernel's layout
  (`kernel_live`, `kernel_unit_bytes`). The JavaScript heap is `memory.jsHeap` where the
  browser reports it; graphics bytes are estimated from sizes, and say so.
- **Counts where things happen, the report when asked.** Every count is kept at an event that
  is already rare or costly (a measurement that missed the memo, a request, a failure, a
  decode, a drawing resized) in `runtime/src/metric-sources.ts`, which imports nothing; a
  renderer, streams and audio register readers there when the build carries them. Views per
  class, images, datasets and records are found by walking the live trees when a report is
  asked for, so nothing is paid per view; a view the walk cannot reach is `memory.outOfTree`.
  A report is read untracked.
- **Checkpoints.** What is live is recorded after the settle that follows the call, and
  compared with the last return to the same name: views per class, views in no tree,
  drawing bytes, images, records, open streams, and memory (on its own only when no count
  explains it). Larger on three returns in a row is growth; one alert per checkpoint names
  everything that crossed the line together.
- **Slimming.** The report module ships only in a program that names `RuntimeMetrics`
  (`compiler/src/capabilities.ts`); the counters ship always.

## Performance

Allocation sits on the hot paths: building rows, opening screens, scrolling a virtualized
list. The design keeps them constant time (a pop by length, a pop by size class, one
integer written). It goes in only if a measured baseline shows nothing slower beyond
run-to-run noise: zero penalty is a requirement (DT, 2026-11-26), checked back to back against
the last pushed commit in a temporary worktree (`alloc-bench.mjs --roots`), with the
production flag and without, eleven runs each, for every counter added. The baseline is taken first, on `main` as it stands, with the machine's
load recorded alongside:

- a kernel microbenchmark: cell blocks, rules and code blocks taken and given at volume;
- frame and settle times from the profiler, `--native`, on the costliest real operations:
  filtering and scrolling the tracker's million issues, calendar view switches, opening and
  closing desktop windows, Presentify's slide list, Venue's seat map;
- build-time cost of a large replicated list (the allocation-heaviest path).

## Holding it

- **The invariant everywhere.** Every test that discards a program, or detaches an island,
  asserts that nothing is still attributed to it. The whole suite becomes the workout.
- **Real workouts for churn within a program.** The eval drives (Venue's 11 flows,
  Presentify's 19) and the corpus apps' behaviour scripts are real user flows on real apps.
  Each runs many times, and every table's high-water mark must flatten after warm-up, on
  both kernels.
- **The cases found here** (rebuilt rows with long expressions, build and discard) stay as
  targeted tests.

## Open questions

1. **`checkpoint` by string.** A string names a state simply; a program with structured
   state composes one (`app.location + "/" + app.mode`).
2. **Code waste.** Power-of-two classes can waste up to half a long block. If long
   expressions turn out to be common, an exact-fit allocator with merging can replace it,
   behind the same two calls.
3. **The Mac host never ends an island's program.** When an island's tenant is replaced or
   its surface goes, `browser/mac-boot.js` drops its own references but never discards the
   program, so it stays whole in memory and its owner is never swept. The web host ends it
   (`disposeApp`) since 947914fe. Found 2026-11-26; not changed, pending a Mac build to test it.

## Order of work

1. The performance baseline (above), with the machine's load recorded. *Done.*
2. The allocator: one pool of view slot blocks by length; code and constants by size class.
   *Done, 947914fe.*
3. Live counts in both kernels (each table's free entries, and what an entry costs), the
   WebAssembly kernel rebuilt. *Done.*
4. Ownership (by tree) and the sweep on discard, with the invariant (after a discard nothing is
   attributed to that program) held by the tests that discard programs and by the soaks.
   *Done.*
5. `RuntimeMetrics`: memory, growth and `internals`, the member and its alert. *Done.*
6. The resource areas: graphics, data, media, text, failures. *Done.*
7. Startup and environment; then frames, input and activity. *Done.*
8. The page export, the inspect bridge, and the Inspector's Metrics view. *Done.*
9. The guide and the reference. *Done.* Issue #35 answered with what was built; #36's
   accounting on per-program holdings.
10. A metrics pass over the bundled apps, each driven in a loop with checkpoints. *Done*
    (2026-11-27): it found a class probe's slot block held for the page's life (fixed), and
    shaped the API (`outOfTreeClasses`, `hidden`, `moving`, `slow`, `cacheClears`).

## Baseline (2026-11-01, `main` at 8fd24784)

`node test/bench/alloc-bench.mjs --runs 5 --browser`; the median of five runs (the fastest in
parentheses). The machine was in use throughout: one-minute load averaged 4.5 (peak 7.4)
through the headless half and 6.8 (peak 8.8) through the browser half, CPU 55–75% idle, with
Chrome and WindowServer the other main consumers. Run-to-run spread was 1–2% headless and
1–4% in the browser, to-do excepted (about 12%).

| case | WebAssembly kernel | JS kernel | high-water gained after warm-up |
|---|---|---|---|
| 50 rows rebuilt, 400× | 7.14 ms (7.06) | 7.96 ms (7.65) | 41,600 code words |
| 50 rows rebuilt, long expression, 200× | 13.72 ms (13.59) | 14.96 ms (14.87) | 2,450,800 code words |
| 500-row program built and discarded, 20× | 72.8 ms (70.4) | 70.9 ms (68.5) | 520,080 cells, 40,160 code words |
| calendar navigation, 300 steps | 0.78 ms (0.76) | 0.85 ms (0.84) | nothing |

| scenario, in Chrome, as shipped | time in turns | building views |
|---|---|---|
| desktop (`tests/assert.mjs`) | 399 ms (394) | 69.7 ms |
| to-do (`tests/assert.mjs`) | 373 ms (343) | 92.7 ms |
| docs (`tests/assert.mjs`) | 2,753 ms (2,714) | 242.6 ms |
| calendar (`tests/states.mjs`) | 94 ms (91) | 53.0 ms |
| tracker (`tests/states.mjs`) | 227 ms (216) | 86.6 ms |

## The adversarial soaks (2026-11-01)

`test/soak/` (its README lists each script) builds and discards views, overlays, motion,
islands and whole programs, and reports what grows per cycle. What it found, and the fix:

| what stayed | why | fix |
|---|---|---|
| every program an AppIsland ever hosted | `disposeApp` took down the environment wiring, never the program; then, one by one: the title mirror (top-level only by intent, but islands render through the same path), the input router's window listeners (retired lazily, on their next event), the file-drop listeners on the island's box, a pane's scroll watch, and one discard callback per mount on the island | `disposeApp` discards the app; each of those now goes with it; a cleared or changed `program` unmounts |
| an overlay open when its owner goes | it stayed on the overlays' stack and held the keyboard claim | `Floating.onRetire` |
| shortcut sets and key claims of nodes that are not views | only views were marked torn down | every node is; `Keys` drops torn-down ones as new ones come |
| the App's interaction driver | it reads a module-level cell, which held it | disposed with its App |
| a State's displaced base rule | held only by the state's stack | disposed with its view |
| a Spring in flight | its own flight is not Animator's run | off the clock with its view |
| visibility rules, one per row | the first value an install lands can arm a second fact's feed, mid-install; the second install was overwritten | installs do not re-enter |
| a cell per read of a torn-down view | a tracked read made one | a retired view is not tracked |
| a virtualized list's measured extents | kept for every record ever seen | pruned past one generation |
| the windowing's two cells | never freed | freed with the list |

Left as they are: cells a fresh layout object or a replaced record holds until JavaScript's
GC collects it (released then; `wholesale-cells.mjs` is flat with GC), and a few KB of heap
per cycle in the browser island soaks with no view, element or listener behind it.
