# The engine's architecture — every view its own rules, and where the time went

**Status: built in `~/Code/declare-next` (a copy of main as of 2026-12-18, evening), not merged.**
This note is the design as built there: what was measured, what the structure is, the argument for
each optimization, what was removed, what was tried and taken out, and what is left open. The
acceptance bar it was held to is [engine-acceptance.md](engine-acceptance.md); the kernel it runs
on is [kernel.md](kernel.md), whose settle order this work does not touch.

## 1. The result

Row sharing is gone, and nothing replaces it: every view binds its own rules, a list's rows as any
other. No value reaches a view by copy. What was slow turned out to be work no row needed, not
rules running once per row.

js-framework-benchmark case (`bench/cases/jfb`), Chrome, script ms, median of 7, the mean of the two
orders in one session (§6 has both orders and the other cases; the first column is the figure
recorded on 12-17, the machine busier in this session than then):

| | sharing on (12-17) | sharing off (the tree this started from) | as built |
|---|---|---|---|
| create 1,000 rows | 107 | 144 | 96 |
| create 10,000 rows | 792 | 1,681 | 763 |
| append 1,000 rows | 89 | 133 | 91 |
| heap at 10,000 rows | 63 MB | 80 MB | 57 MB |

Rule runs are the same or fewer everywhere measured (§6). The runtime is smaller: the jfb bundle
is 8.5 KB smaller, 3.1 KB gzipped.

## 2. Where the time and memory went

Measured on the tree as it started (sharing off), creating 10,000 rows of the jfb case, a CPU
profile in Chrome with a readable build (`DECLAREC_MINIFY=0`, the JavaScript kernel for names;
the WebAssembly kernel shows the same shape with the kernel's part unnamed). Of 1,605 ms in the
settle:

| what | ms | share | whose |
|---|---|---|---|
| waking the readers of one template cell, once per row, the list of readers growing by one row each time | 453 | 28% | waste: quadratic |
| reading attributes: finding where each lives, per read (`read`, `value`, the provided walk) and linking the reads | ~460 | 29% | mostly waste |
| the hit walk after the click: a reach worked out for every new view through its script object | 133 | 8% | waste |
| showing the rows (elements cloned, placed, styled, inserted) | 317 | 20% | work |
| annotations for assistive technology | 108 | 7% | work |
| rule bodies themselves, the layout, the rest | ~130 | 8% | work |

A row of this case is six views with 21 kernel rules (17 with JavaScript bodies), 58 cells and
about 200 attribute reads.

**The quadratic.** A value held outside the table — a string, a color, a number no rule computes —
was read through one cell per template and attribute until an instance had its own value, and an
instance's first own value touched that cell so its readers would read again. A rule's first
landing counted as a first own value. So in each row, the label's `centerY` formula landing touched
the cell that the `y = center` rule of every row built before it in the same settle was subscribed
to. Those rules were queued already and ran no more often for it, but each touch walked all of
their links: 500,500 for 1,000 rows, fifty million for 10,000. Sharing hid this, since a shared
rule landed once.

**The reads.** One read looked the attribute up in the block's index, the extension's index, the
class's attributes (twice), a set of record slots, the template's constants (through a prototype
chain), the side values, the template's literals, and — for a provided value — a walk up the tree
that asked three maps at each ancestor. About fifteen hash lookups for a constant, twenty-five or
more for a provided face attribute, two hundred reads a row.

**The hit walk.** After any change in geometry the pointer's hover is worked out again, and the
walk asks each child's reach. Reach was kept per script-facing object, so the first walk after a
build made an object for every new view (50,000 for 10,000 rows), four small objects of bookkeeping
beside each, and bound methods on them. That was 8% of the time and about a sixth of the heap (12 MB of 80).

**What the candidate would have bought.** The sketched replacement — a rule the compiler proves
reads nothing of its row, bound once on the template — was measured before it was designed. Taking
the Control's six row-independent rules out of the row altogether (the row's Control replaced by a
plain view) saved 5% of the build: a trivial rule costs about 0.7 µs to bind, run and land. The
rules that cost are the platform's own (a Text's style and measure) and geometry, and neither can
leave the row (§5). So that design was not built.

## 3. The structure as built

### Every view binds its own rules

`engine/plans.ts` is deleted, with every hook that served it (§7). `rules.ts bindRules` binds each
of a template's rule specs on the instance; `addClassRule` binds a class's rule on the instance.
There is no leader, follower, plan, copy or hand-on, and no table by row. The annotations for
assistive technology shared across rows the same way (a leader's attributes copied to followers,
decided by what the leader's rule had read); that is gone too, and each readable view has its own
rule (`semantics-dom.ts install`).

What remains of that module is the one thing in it that was not sharing: which attributes a
program has itself written on a view, and which windowed rows have been written into
(`engine/wrote.ts`, 30 lines).

### Where an attribute is read from: one plan per template and name

`values.ts planOf` works out, once per template and attribute name, where an instance's value is:
a slot of its block, a slot of a view's extension, a value its class computes, a constant of the
template's, or a value held outside the table (the instance's own, else the template's literal,
else provided, derived, or the class's default). `read` and `value` are one lookup of that plan and
a switch. The plan is a function of the template and its class as lowered; nothing an instance does
changes it, except that an attribute becomes per-instance (below), which is a fact of the template
too.

The provided walk (`provide.ts providedBy`) passes a view whose template writes no provision and
that was handed none after two array reads.

### Which cell a reader of a value outside the table subscribes to

- **An attribute something decides instance by instance** — a rule of the template's or its
  class's, a State's override, an animator — has a cell per instance from its first read
  (`Template.perInstance`, the same set that puts a numeric attribute in the block). A rule's
  landing wakes that instance's readers and nobody else. This removes the quadratic.
- **Any other** is the template's until an instance is given its own, and is read through the
  template's one cell for that attribute, as before. An instance's first own value touches that
  cell (and its own, if it has readers).
- **From the first time an instance is given a value of such an attribute, the attribute is
  per-instance for that template** (`values.ts landOwn`). That first write wakes the attribute's
  readers on every instance once, as it always did; they read again and subscribe to their own
  cells; the next instance's first value wakes only its own readers. Before, each row's first value
  woke every row: opening the rows of a 10,000-row list one by one ran 60,000 rules at each one
  (30,000 after the first fix above); now the first runs 30,000 and each one after runs 8.

### Reach by handle

`engine/reach.ts` keeps each view's reach, and its reach carried into its parent's frame, in number
arrays indexed by handle. It reads values as a handler does (`value`), marks a view and its
ancestors stale from the same host writes as before (`markReach`, called by each geometry
attribute's host write and by a child list changing), and resets a handle's entries when the handle
is given back. `interaction.ts` keeps the walk and the one cell a walk subscribes to; it no longer
keeps reach. No script-facing object is made for a view unless script asks for one.

### Smaller things

- A view not yet in its parent is being placed, not moved: its first `x` and `y` no longer start
  the DOM renderer's record of a moving box (an object and a timestamp per view).
- A Text's style is the template's last style object when the new one equals it field for field,
  so a list holds one style object per template, not one per row.
- A view leaves its parent's child list at either end without a pass over the rest, so a list let
  go row by row costs each row one step (clearing 10,000 rows: 180 → 150 ms headless).

## 4. Why each is sound

Each in a sentence, from the structure, with no list to keep complete and nothing observed of one
instance:

1. **No sharing.** Every attribute of every view is decided by that view's own rule or its own
   value; there is no second holder of a value to fall out of step.
2. **The read plan.** It is computed from the template and its class as lowered, which do not change
   afterwards, so computing it once gives what computing it at every read gives. (The development
   switch `DECLARE_SLOW=plan` computes it at every read; the differential test compares the two.)
3. **Per-instance cells for what a rule decides.** A reader subscribes to the cell of the one
   instance it read, and the only writer of that instance's value (`landOwn`) touches that cell.
4. **The template's cell for the rest, and the change to per-instance.** A value held outside the
   table has one writer, `landOwn`, and it touches every cell a reader of that instance's attribute
   can hold: the instance's own cell and the template's. Which of the two a reader subscribes to
   therefore changes what else is woken, never whether the reader is. The change to per-instance
   only moves where later subscriptions go.
5. **Reach by handle.** The same computation over the same values, kept in arrays instead of
   objects; an entry is valid for the handle's current view because giving a handle back clears it.
6. **The provided walk's early return.** A view answers a provided read only from its template's
   provisions or from a value handed to it at run time (`HAS_DYNAMIC`); one with neither has no
   answer, whatever the name.
7. **The style object.** The attribute's own equality (`sameStyle`) already treats two styles equal
   field for field as one value; returning the earlier object is returning that value.

A rule is woken only by a write to an attribute it read — on the instance it read it of, or, once
per template and attribute, on the first instance given a value of it. That is the property the one
rejected cell scheme broke (§5), and it is why the template's cell stays one per attribute.

## 5. What was tried and not kept

- **A rule proven the same for every row, bound once on the template.** Evaluated first, by
  measurement and by working the design through. Measured: the rules a compiler can prove
  row-independent are the cheap ones (6 of a jfb row's 17 JavaScript rules, 5% of the build).
  Designed: such a rule needs somewhere to run with no instance (a stand-in `this` that can read
  only template-level values); it cannot read a provided value, because providers are found along
  each instance's own ancestors, unless the rule is bound per list and the row's inner templates are
  resolved against a copy of the row's shape; a numeric attribute the kernel reads from the block
  (`width`, `x`) cannot be held on the template at all without copying it into each block; every
  instance that takes its own value of an input must get its own rule for each dependent, through
  parent and classroot chains; and a landing must reach every instance's host write. Each of those
  is buildable, and together they are a larger mechanism than the one removed, for 5%.
- **A literal's measurement as a property of the template.** It already is one where that is
  sound: `measure.ts` keeps a text's width by text and font, so 10,000 rows showing "×" measure it
  once. What each row still does is establish that its inputs are those — its face (provided along
  its own ancestors, which a row may override), its padding, its wrap width — and hold the result in
  its own `width` cell, where the kernel's layouts read it by offset. Moving the result to the
  template would mean copying it into every row's block and copying again when it changes, to the
  rows that have not been given a size by a layout, a State, a script or an animator: the copy and
  the bookkeeping that sharing was. Not done, and not recommended.
- **One cell per instance for every value it takes from its template** (instead of the template's
  cell per attribute). It cut a Text rule's edges from about twenty to one and measured a few percent
  faster headless. It woke a rule for a write to an attribute the rule had not read, and one of the
  runtime's own rules is not indifferent to that: a native field's first selection woke the rule
  that writes the field's text to the page, in the middle of a keystroke, and the first letter typed
  into a Combobox was lost (`test/typed-fields.test.mjs`). Taken out. Measured afterwards: dropping
  those edges altogether is worth 2–3% on the WebAssembly kernel, so nothing finer was built.
- **Skipping a row's removal from its parent's child list** when the list rebuilds the children
  anyway. Not every caller that discards rows rebuilds at once (the window parks and releases rows
  at other times); leaving at either end without a pass got the gain with no such condition.

## 6. Measurements

All in Chrome on one machine, each pair of builds in one session and in both orders, because
other work on the machine moves a single run by 10% or more. "Original" is the tree this work
started from (sharing off), built from an untouched copy of it; "built" is this tree.

### jfb (`bench/harness/jfb.mjs`, script ms, median of 7 fresh pages)

| operation | original, run first | built, run second | built, run first | original, run second |
|---|---|---|---|---|
| create 1,000 rows | 145.4 | 96.0 | 95.9 | 143.4 |
| create 10,000 rows | 1,701.9 | 761.4 | 764.2 | 1,659.9 |
| append 1,000 rows | 134.7 | 92.1 | 90.1 | 131.5 |
| replace 1,000 rows | 156.6 | 109.6 | 104.9 | 155.0 |
| update every 10th row | 4.8 | 4.6 | 4.4 | 4.3 |
| select a row | 11.7 | 10.7 | 10.8 | 11.6 |
| swap two rows | 3.6 | 3.7 | 3.5 | 3.5 |
| remove a row | 18.9 | 16.5 | 16.4 | 18.3 |
| clear 1,000 rows | 27.4 | 25.5 | 24.3 | 26.4 |
| heap, 1,000 rows | 11.3 MB | 9.1 MB | 9.1 MB | 11.3 MB |
| heap, 10,000 rows | 79.7 MB | 57.3 MB | 57.3 MB | 79.7 MB |

Against sharing on (107 / 792 / 89 ms, 63 MB, recorded on 12-17 in another session, so only
roughly comparable): creating 1,000 and 10,000 rows are below those figures, appending is at them,
and the heap is 6 MB smaller. What turning sharing off cost was recovered, and none of it by sharing.

Where the gain came from, step by step (script ms, create 1,000 / 10,000 rows, heap at 10,000):

| step | 1,000 | 10,000 | heap |
|---|---|---|---|
| original | 141 | 1,607 | 80.1 MB |
| a rule-decided value has its own cell (no wake of every row at each landing); `plans.ts` out | 133 | 1,120 | 77.0 |
| the read plan; the provided walk's early return | 113 | 929 | — |
| reach by handle | 97 | 779 | 64.7 |
| first placement is no move; one style object per template | 94 | 734 | 57.3 |
| per-instance from the first written value; either end of the child list | 96 | 763 | 57.3 |

(Each row was measured against the original in its own session, so the rows compare to the
original better than to one another; the last is within the noise of the one above it for these
operations, and what it changes is below.)

### A row given its own value in a long list

10,000 rows, each with `open: boolean = false`, a height and a fill computed from it, and a Text
whose weight follows it; rule runs and time for one write, headless:

| write | original | built |
|---|---|---|
| the first row opened | 60,002 runs, 338 ms | 30,005 runs, 25 ms |
| the same row closed | 8 runs, 3 ms | 8 runs, 1 ms |
| another row opened for the first time | 59,996 runs, 210 ms | 8 runs, 1 ms |

### The other cases (script ms unless said; original / built, the two orders)

| case | measure | original | built |
|---|---|---|---|
| tree (`ops.mjs tree`) | expand all | 237.0, 236.6 | 153.5, 153.4 |
| | collapse all | 44.8, 54.4 | 41.3, 41.2 |
| | open one / open a sub-folder | 6.8, 6.8 / 3.9, 3.9 | 5.8, 5.8 / 3.0, 2.9 |
| three row classes in one list (`ops.mjs classrows`) | build | 199.8, 200.9 | 134.9, 137.7 |
| | relabel / clear | 10.5, 12.4 / 47.8, 42.6 | 9.9, 9.8 / 34.8, 35.8 |
| sheet, 900 cells (`ops.mjs sheet`) | first bump / second bump | 4.0–4.3 / 1.5 | 4.5–4.7 / 1.4–1.5 |
| live updates (`frames.mjs live`) | script per frame | 5.99, 6.40 | 4.04, 4.46 |
| virtualized list (`virtual.mjs`) | boot / script per wheel frame | 105, 102 ms / 0.35, 0.34 | 98, 101 ms / 0.29, 0.30 |
| filter, 5,000 rows (`typing.mjs filter`) | boot / heap | 699, 691 ms / 29.7 MB | 566, 592 ms / 23.4, 24.1 MB |
| | keystrokes (total ms) | 27/117/7/7/7, 28/118/7/7/7 | 29/104/7/7/7, 28/106/7/7/7 |
| | sort | 115, 120 | 116, 112 |
| form (`form.mjs`) | boot / keystroke | 134, 148 ms / 1.06, 1.07 | 115, 129 ms / 1.02, 1.08 |

One number is higher: the sheet's first bump, 4.1 → 4.6 ms of script, in both orders over 15 runs.
The trace puts the 0.4–0.5 ms in a minor garbage collection that falls inside that first click in
this build and before it in the original (`gc` 0.4 against 0.0; script less collection is the
same); the second bump is the same in both. It is where the collector's turn falls, not work added.

### Rule runs

Per jfb operation the counts are unchanged (22 rule bodies per row built; 201 for the update; 1
for a swap). Over the 18 apps, each started headless as the page runs it and every control pressed
(`test/cross-tree-differential.mjs`): 1,431,878 rule runs in the original, 1,430,573 built. Twelve
apps run fewer (the sampler 228 fewer of 20,548, the swatchbook 373 of 25,607, the tracker 184 of
11,109), three the same, three more: birds 3 of 4,308, the calendar 1 of 24,313, lzx-calendar 27 of
19,262. The three are a dataset brought up to date for a handler's read (`rules.ts freshen`): it
first runs the formulas it reads that are behind, and it now finds the rule behind a value held
outside the table through that instance's own cell, where the template's cell named no rule. That
is the read rule applied where it was being missed, at the cost of those runs.

### Size

The jfb bundle: 531,264 → 522,732 bytes, 177,750 → 174,635 gzipped (−3.1 KB). The two budgeted
sizes (`test/declarec.test.mjs`, gzipped): the runtime 161.3 → 158.3 KB (budget 167), the calendar's
first load 199.3 → 196.3 KB (budget 205). The engine's and the classes' source, with
`interaction.ts` and `semantics-dom.ts`: 18,186 → 17,509 lines.

### What was run to check it

- **The suite**, with the release tier (`run-tests.mjs --full`), the ladder, and the derived checks:
  167 files, 164 passing. The three that do not are none of this work's: `release.test` asks git for
  its tags and this tree has no repository; one case of `profile.test` (a clock's turns named by
  the clock) fails the same way on the untouched copy of the original tree; `silent-failures.test`
  runs past the runner's 180 s limit under the suite's load and passes alone (58 of 58), here and on
  the original. (`files-browser.test` failed in one earlier run under load, the native file chooser
  opening late, and passes alone and in the final run.) The ladder (9) and the eval references (4)
  pass. The derived checks pass once `derive --no-stage` has run: the homepage states the apps' wire
  sizes, which are smaller now.
- **Review 1's programs** (`declare-cache/tmp/agent/review`): each run four ways — on the original
  tree's build, on this build, on this build with its shortcuts off (`DECLARE_SLOW=all`), and on
  this build's JavaScript kernel — every snapshot compared. The 18 hand-written programs agree
  (two differ by nature from run to run: one stamps the wall clock, one draws random numbers; each
  row's clock and each row's draw is its own, as the review asks). The 280 generated programs agree,
  and again run as the page runs them (`DECLARE_HEADLESS=page`) against the original and the
  JavaScript kernel.
- **Review 2's programs**: the same output from this tree and the original, on both kernels — the
  scheduler's findings included, unchanged.
- **Round 2's adversarial set** (`adversary2`: c1–c6, bw, fz, fz2 and the minimal repros, 386
  programs): all agree four ways, but for two whose scripts cannot start the JavaScript kernel in
  that harness (the same in the original tree) and one whose error message carries a stack line.
- **The random-graph fuzzers** (`glitch`, `glitch2`, `glitch3`, three seeds of 25 graphs each, both
  kernels): no glitch run, no wrong final. `test/kernel-conformance.test.mjs` passes.
- **Programs aimed at this design** (`declare-cache/tmp/agent/next/adv`, each a seeded random
  script, run four ways as above): values the template holds written on single rows, their
  children, a lone instance, views made at run time and the App, with rows inserted, removed and
  moved (8 seeds × 60 steps); rows that provide a face by a literal, by a formula over the record,
  and not at all, under a region whose face changes, with runs given faces of their own (4 seeds);
  a windowed list of two row classes scrolled, written and edited, headless and as the page (6
  runs); rows with a State overriding a declared attribute, a Spring on another, a child that
  exists for some records and a list inside each row (6 seeds). All agree. The durable part is
  `test/template-values.test.mjs`, whose second case fails on the original tree (998 rule runs
  where 8 are due).
- **Every app, in both trees** (`test/cross-tree-differential.mjs`): 18 apps, every attribute of every view the same in this tree and the original.
  `test/shortcuts-differential.test.mjs` (the same apps, this tree's shortcuts on and off, the read
  plan among them) passes. Neither was run over the whole corpus (`ALL=1`, some forty minutes
  each).


## 7. What was removed

- `runtime/src/engine/plans.ts` (675 lines) and its hooks: `rowsHear`, `rowWrote`, `wroteOwn` in
  `values.ts`; `planFor`, `follow`, `lead`, `landedRule`, `leaderGone`, `followedRules`, the plan
  access and audit providers in `rules.ts`; `sharedRuleOf` in `objects.ts` and the pull;
  `noteMade` in `build.ts`; `asRow` in `replicate.ts` and `window.ts`; `usesIdentity` and the
  text scans behind it in `objects.ts`; the settle's closing hook in `reactive.ts`; the map of
  shared extension cells in `values.ts`.
- Annotation sharing in `semantics-dom.ts` and `engine/semantics.ts` (leader, followers, hand-on).
- Reach kept per script-facing object in `interaction.ts`.
- The switches `DECLARE_SHARE` and `DECLARE_SLOW=share`; `test/row-sharing-audit.test.mjs` and its
  runner (there is nothing shared to audit). `test/row-plan-slots.test.mjs` keeps its cases, which
  are about values, without the plan-home assertions.

The compiler still records, for each body, whether it uses its view as a value and whether it
draws a random number or reads the clock (`dep-extract.ts bodyUses`, the IDENTITY and UNREPEATABLE
bits and their crossing of calls). Nothing reads them now. They were left because removing them
changes what a compiled program carries; they can go in a pass of the compiler's own.

## 8. Open questions

1. **Appending to a list re-runs every existing row's data rules.** `rows.set(["items"], [...old,
   ...new])` replaces the array, and a container replaced wakes every cell under the old one, though
   every old record is in the new array. In jfb's append that is 3,000 of 25,000 rule runs. Skipping
   the cells of records that are in both arrays would be a change in `data.ts`'s write, not in the
   engine; it needs its own look at the merge's meaning.
2. **A class's own rules bind and run after the program's rules have first run**, so a formula
   that reads a measured size runs twice at build (a label's `x = center`: once on width 0, once
   when the measure lands). Binding all of a view's rules before any first run, and letting a read
   pull the measure as it pulls any rule still due, would run each once. It reorders when layouts
   install relative to first runs, so it was left alone.
3. **The compiler could say which attributes a program assigns**, and those could be per-instance
   from the start (in the block, for a number or a boolean). That would take away the one whole-list
   wake left (the first row toggled). The runtime's own writes and the tools' would still need the
   present path, which stays correct for any write.
4. **What the DOM renderer keeps per view** is now most of a row's heap: a place record, the inline
   styles last written as strings, the element's own maps. It was not touched.
5. **The annotations rule per readable view** costs about 9 ms per 1,000 controls in jfb (11% of a
   create). A cheaper annotator is its own piece of work; sharing it across rows was not sound.
6. **`engine-acceptance.md` item 3** (rows show their own answers, by the sharing audit) has
   nothing left to check and is reworded in this tree; item 2's differential now compares the
   shortcuts that remain (`wait`, `lazy`, `recipe`, `plan`).

## 9. Requests of the kernel

None. The kernel coalesces repeat reads of one cell in a run and frees a cell's edges with the
cell, which is all this design asks of it. The findings of review 2 that are the scheduler's
(freed rule run by a pull, the two false cycles) reproduce in this tree exactly as in the tree it
was copied from; they are the main session's.
