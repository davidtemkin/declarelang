# interactive — the work each frame costs, and startup, on every renderer

Drives the same interactions on the DOM, canvas and GPU renderers in Chrome and on the Mac
host, and reports what each frame cost and where that work happened (`run.mjs`); and opens
the same programs on each, cold and warm, to time their startup (`startup.mjs`). Both run
the same way every time, so they compare renderers in one tree, or one tree against another
revision.

```sh
# all four renderers, every scenario, three rounds
DECLARE_MAC_APP="Declare Mac Next" node tools/internal/benchmarks/interactive/run.mjs

# the short run: the four core scenarios
node tools/internal/benchmarks/interactive/run.mjs --set core

# some of them
node tools/internal/benchmarks/interactive/run.mjs --renderers dom,canvas --scenarios tracker,calendar --rounds 5

# startup
node tools/internal/benchmarks/interactive/startup.mjs --apps empty,calendar,tracker

# this tree against another revision, in the same session
node tools/internal/benchmarks/interactive/run.mjs --app "Declare Mac" --b ~/Code/declare-older --b-app "Declare Mac Older"

# a report from saved results
node tools/internal/benchmarks/interactive/report.mjs my-apps/bench-results/interactive-…/results.json
```

Each run writes `results.json` (every run's figures and the stamps below) and `report.html`
(charts and tables) to `my-apps/bench-results/interactive-<time>/`, or to `--out`. Every
window opens in the background: nothing takes focus.

## What it measures

**Scenarios.** `scenarios.json`, versioned, most taken from main's census
(`tools/internal/gpu/census-scenarios.json`). Each is a program and its steps (clicks, horizontal drags,
wheel ticks, or an idle animation watched) in the 1280×800 content, sent every 16 ms on a
fixed clock, after any unmeasured `before` steps that set it up (a tab opened, a list
scrolled back). `set: "core"` marks the four of the short run. A click on a control aims
at the view by its label or path (`["clickView", "\"Month\""]`, `["dragView",
"\"Volume\"", 0.1, 0.9, 40]`): each renderer reports where it put that view (the inspect
bridge's `rootPoint`), so the step never goes stale as a program's layout changes. Fixed
coordinates went stale for three of the census's clicks.
Chrome gets them through its DevTools input protocol; the Mac host's own timers make them
through its control channel. Change a scenario only with a new version number: results record
the version they ran.

**The window.** From the first input to the scenario's `window`, then on until the
renderer's processes go quiet (under 10% of a core for 100 ms, at most 1.5 s more). Work a
renderer defers past the last input, such as raster and compositing, falls inside it.

**Frames shown.** Chrome's display compositor's frames (`Display::FrameDisplayed`); the Mac
host's Core Animation commits (its main-thread trace). Frame rate, the longest gap and
hitches (gaps over 17.5 ms: two or more refreshes missed at 120 Hz) are judged while the
input runs. The two counts differ in kind: Chrome's compositor shows frames it animates on
its own (smooth scrolling between wheel ticks, overscroll), even when the page doesn't
change; the Mac host shows a frame when something it holds changes, one per wheel tick.

**Work per frame.** Every thread's own CPU time over the window (`threads.py`, macOS's
`proc_pidinfo`: named and complete, with no privileges needed for one's own processes),
divided by the frames shown and put in a segment by the thread's name:

| Segment | Chrome | Mac host |
|---|---|---|
| Declare | the page thread's script (Blink's share taken out, from the trace), the page's workers | the runtime thread |
| Platform page work | Blink's style, layout, paint and commit on the page thread; the renderer's thread pool (V8's compiler and GC helpers, decoding); the GPU renderer's shell page | the main thread (AppKit, the Core Animation commit); the host's system threads (JavaScriptCore's compiler, Core Animation); WebKit helpers for web islands |
| Chrome compositor and raster | the renderer's compositor and raster threads; the display compositor (Viz) | — |
| Chrome GPU process | the rest of the GPU process | — |
| Unattributed | threads with no name | threads with no name |
| WindowServer | its CPU above its idle rate, read just before the input | the same; it also renders the host's layers |

The segments run in parallel, so their sum can pass a frame's 8.3 ms without dropping
frames. The busiest single thread is what sets the frame rate, and the report charts it
against that budget.

Chrome's browser process is left out: it carries this harness's DevTools input. Its CPU is
recorded as `browserMs`.

**Stamps.** Each result records the scenarios' version, each tree's version and a content
hash of its built runtime, compiler and GPU outputs, each Mac app's toolchain stamp, Chrome's
version, the machine, macOS, and the load average before and after every run.

## Startup

`startup.mjs` opens each program in `scenarios.json`'s `startup` list. Compiling is
excluded: each program's compiled form is cached first, by opening it once. Then:

- **Chrome:** a fresh profile per program; after that first open its HTTP cache is emptied
  (scripts, fonts, data, V8's code cache), and the timing starts at the navigation, in a
  browser already running: cold. Warm is a second navigation, every cache in place.
- **Mac host:** the timing starts at the launch of its process, so it includes the launch:
  cold. Warm is a second launch.
- **Before measuring,** each program is opened once on each Chrome renderer, unmeasured: the
  dev server compiles a program on its first request, and that is not the renderer's cost.

An open has settled when the processes running the page have been quiet (under 8% of a
core for 400 ms): Chrome's renderer processes, or the Mac host. Chrome's GPU and browser
processes are left out of that test, because from a second open on they can stay busy for
seconds with their own upkeep (writing the GPU shader cache, it appears), whatever the
program does; their CPU still counts until the page has settled. One trace covers both of a
program's opens: a second tracing session leaves Chrome busy afterwards.

For each open it records the first frame with the program in it, the last frame before
everything went quiet (settled), the runtime's own first-frame figure where it reports one,
Chrome's boot path and in-page compile time, and the CPU of every process involved until
settled. An empty program (`test/probe/safearea-default.declare`) is the baseline: what
opening any program costs, launch included.

## Comparing

**Across renderers**: one tree, the renderers alternating each round, medians reported.

**Across revisions**: `--b <tree>` runs a second tree in the same session, each renderer's
two trees side by side, the whole order reversing each round. The report gives the median of
the paired changes and their range. This machine's load varies, so this is the comparison to
trust; a result file saved earlier is a record, and comparing against it is only indicative.

**Before calling a regression on the Mac host, attribute it.** Raw counts — a dropped
frame, a worst pause — swing with machine load and have flipped between builds from one
round to the next. The host's main-thread trace (`DECLARE_MAINTRACE=1`, read with
`ctl maintrace`) records each display tick and each commit applied, so a missed frame can be
charged to our own commit, or to something else (load, input arriving late). In 2026-11 an
apparent scroll regression on the homepage was load and wheel arrival: attributed, our
commits caused no misses in either build. Compare two flows inside one binary where a
switch allows it, so the instrumentation is identical.

A second revision is a separate copy of the tree at that commit (not a git worktree), built
with `npm run build`. Its Mac app, built under
its own name (`DECLARE_MAC_APP`), goes with `--b-app`. Without `--b-app`, the Mac host isn't
run for it.

## Diagnostics

`BENCH_DEBUG=1` logs each Mac control command. `BENCH_KEEP_TRACE=1` keeps each Chrome trace
and prints where it is.

## Adding a browser

The method doesn't depend on Chrome: the window, the input's pacing, per-thread CPU from
macOS and WindowServer apply to any browser. What's Chrome's is in `chrome.mjs`: the input
protocol, where frames shown come from, and which threads fill which segment. Another
browser is another adapter with those three things.
