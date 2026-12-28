# Introspection — asking a running program about itself

A running Declare app can be **queried as data**: its tree, each node's geometry, every
attribute's live value, and — the payoff of static dependency extraction — *why* an attribute has
the value it has. One vocabulary serves three consumers: [`verify`](declare-docs:operational:verify)'s
behavior rung, the Inspector, and any program or agent driving a browser.

This is a language feature, not a test hack. A model cannot glance at a screen; a person
cannot see a dependency graph. Both need the same answers, so both ask the same questions.

## The bridge

Every **top-level** app installs `window.__declare` at mount. An app embedded in an
island does not — it would fight the page's owner for the name — but it is still
inspectable: the island hands its child app to the Inspector directly, along with a live
page origin for the island's box, so picking and highlighting land on the child's own
coordinates.

One more exception, and it is deliberate: a **production build** (`declarec`)
ships the bridge as a stub — the ~6.5 KB inspect surface is dev tooling, and slimming it
out is part of what the build is for. The stub is not silent about it:
`window.__declare.stub` names what happened and the way back in. Two ways back: a
program that answers questions about itself *in production* declares it — `ship [ inspector
= true ]` keeps the bridge, the Inspector (compiled ahead, so no compiler is needed to open
it), source positions, and error prose in the package — and a debug build (`declarec
--debug`) keeps all of that plus the program verbatim. Either is the right mode for an
artifact you intend to `verify` or question after the fact.

```js
window.__declare.inspect("app.dock.row.calIcon")
window.__declare.explain("app.dock.row.calIcon", "width")
```

| call | returns |
|---|---|
| `inspect(path?)` | the subtree as data — see **InspectNode** below. No path = the root. |
| `find(path)` | the live node, or `null` |
| `explain(path, attr)` | **why** an attribute holds its value — see **Provenance** |
| `slots(path)` | every attribute with its live value and origin (`constraint` / `set` / `default`) |
| `expand(path, attr, trail?)` | one level of a record/array/`Dataset` value — lazy, for deep data |
| `at(x, y)` | `{ path, kind }` of the topmost view at a point — the same coordinates `rootX`/`rootY` report, so `at(rootX, rootY)` names the node back |
| `explainHit(x, y)` | what a press at that point lands on, and why — each view on the walk and what made it the target or passed it by |
| `explainKey(key)` | who would take a key pressed now (`"Space"`, `"⌘S"`, `"ArrowDown"`), asked before the press: each stop of the walk from the focused view out to the App — its binding, shortcut, pane (and whether it is at its edge) or stop — and `takenBy`, the first that surely takes it. A step marked `maybe` is code that decides as it runs: a command that may return `false`, an `onKeyDown` of the view's own. Nothing runs and nothing scrolls |
| `dependents(attr)` | every `(path, attr)` whose constraint reads that name |
| `evaluate(path, src)` | evaluate Declare in a node's scope — read, set, bind, or add a view; the answer's `text` is a summary (`array[14]`) and its `value` the result itself, as data (adding a view needs the parser, which rides the compiler bundle: open the Inspector first — `⌃⌘I`, or `?inspector`) |
| `stats()` | `{ nodes, ownedSlots, motionBusy }` — leak and perf canaries |
| `trace` | **what changed, and why** — `start(n)`, `read()`, `text()`, `stop()`, `clear()`; see **The wake trace** |
| `clock` | deterministic time — see **Motion** |

**Addressing** is by dotted path from the root: named members where they exist, child
index where they don't — `app.bar.brand`, `app.board.grid.3.4`. The same strings appear
in `inspect().path`, so a result can be fed straight back as a query.

### InspectNode

```
{ kind, name, path,
  x, y, width, height,        // local
  rootX, rootY,               // where it is SEEN, relative to the root
  visible, shown, inView,      // own attribute / effective (ancestors too) / not clipped away
  text?,
  attrs,                      // own values, JSON-reduced
  children[] }
```

`kind` is the authored class name (`DockIcon`, `App`) — resolved so it survives
minification, which a bare `constructor.name` does not.

`rootX/rootY` is where the view is **seen**, with every enclosing scroll taken out — so
`at(rootX, rootY)` finds the node again, and a synthetic pointer aimed there lands on it.
(It is not a sum of ancestor `x`/`y`: that reports where a view *would* be if nothing had
scrolled, which is the same answer right up until something does.)

`visible` is what the program says about *this* node; `shown` is whether it actually
appears, folding in every ancestor. Read `shown` when you are asking "why can't I see
it" — a node inside a hidden panel reports `visible: true`, truthfully and uselessly.
`inView` goes one step further: shown, and some of its box survives every clip above
it — a pane, a clipping view (unless `ignoreClip` lets the child out), and
the window. A row in a pane parked off-stage is shown and not in view; pick
the rows a test acts on by `inView`.

### Provenance — the `explain` answer

```js
> __declare.explain("app.dock.row.calIcon", "width")
{ attr: "width", value: 146.58, set: false,
  constraint: {
    label:  "DockIcon.width",
    static: true,          // wired by the compiler, not re-tracked per run
    live:   false,         // true = typed in at runtime; temporary
    source: "this.rest * (1 + 0.5 * Math.pow(Math.max(0, this.near * this.env), 2))",
    pos:    { line: 1125, col: 14 },
    deps:   ["this.rest", "this.near", "this.env", …]   // the exact read-paths
  },
  spring: null }
```

`deps` is the compile-time dependency graph, shipped to runtime and queryable by name.
That is what makes "why is this value what it is" answerable at all: `set: true` means a
handler wrote it, a `constraint` means it is derived and names its inputs, `spring`
means an animator is driving it right now, and all three absent means it is riding its
class default.

### Motion — the driven clock

Animation is otherwise unassertable: real frame timing varies, so a spring's value at
any instant is a coin flip.

| call | effect |
|---|---|
| `clock.manual()` | take the clock — motion advances only when you say so |
| `clock.step(ms)` | advance exactly that far |
| `clock.settleMotion(maxMs)` | run in-flight motion to rest, frame-exact; `false` if it never settles |
| `clock.auto()` | hand the clock back to the browser |

### The wake trace — what changed, and why

`explain()` is the provenance of a *value*. The trace is the provenance of a *change*:
which user code ran, what its writes changed, and every attribute the settle changed in
response — each named by the rule that wrote it. It is the question a reactive program
otherwise leaves you to infer from symptoms, since nothing here is on a stack.

```js
window.__declare.trace.start(64)        // keep the last 64 settles
// … click, tick, arrive …
window.__declare.trace.text()
```

```
#12 +418.2ms (1.4ms, 3 runs) ← onClick on Button 'more'  triggers: app.limit 40 → 80
    app.list.footer.height 132 → 0 ← { issues.loaded } (line 229)
    app.list.col.height 612 → 480 ← SimpleLayout
```

| call | returns |
|---|---|
| `trace.start(n?)` | begin recording; the ring keeps the last `n` settles (default 64) |
| `trace.read()` | `[{ n, at, ms, origin, runs, triggers, changes, unnamed }]` — see below |
| `trace.text()` | the same, as lines |
| `trace.stop()` · `trace.clear()` | stop recording (what was recorded stays readable) · forget it |

Each settle: **`origin`** — the user code that ran before it (`"onClick on Button 'go'"`,
`"onTick on Time 'clock'"`, `"DataSource 'live' arrived"`); **`triggers`** — the attributes that
code wrote, with values; **`changes`** — the attributes the settle changed in response, each with
`by: { rule, source, line }`; **`runs`** — how many rules the kernel ran (a settle can run
hundreds and change nothing, which is itself an answer). A attribute holding a number, a
boolean, or a short string carries `from`/`to`; anything else is named and left to
`explain()`. Off, the trace costs one null check per write; on, a copy of the value table
per settle — a reading, never a debugger.

## Assert scripts — `verify` rung 5

Rung 5 runs the compiled app **in a real browser**, drives it with real input, and
asserts through this bridge — never through DOM selectors, so an assertion is written at
the language's altitude and survives any change to how a view is realized.

```js
// checks.mjs — npx declare-verify app.declare --assert checks.mjs
export default async ({ drive, expect }) => {
  await drive.click("app.dock.row.calIcon");
  await drive.settleMotion();

  await expect.visible("app.wins.0");
  await expect.text("app.bar.mb.0", "Calendar");
  await expect.approx("app.dock.row.calIcon", "width", 72, 1);
}
```

**`drive`** — `click(path)` · `drag(path, dx, dy, steps?)` · `wheel(path, dy, dx?)` · `key(name)` · `type(text)` ·
`tab(n?)` · `wait(ms)` · `settleMotion(maxMs?)` · `settleData()` · `traceStart(n?)` ·
`trace()` · `traceText()` (the wake trace, above — what the drive you just did changed, and
why) · `requests()` (what the program has sent) · `page` (the browser page the app is
loaded in, for what the vocabulary doesn't cover).

Note `click(path)` computes the point from `inspect()` and dispatches a **real** press
there — so it exercises the actual hit-test. It reaches what a user would reach, not
what you meant; that is the point.

**`expect`** — `exists(path)` · `visible(path)` · `hidden(path)` ·
`attr(path, name, value)` · `approx(path, name, value, tol?)` · `text(path, contains)` ·
`count(path, kind, n)` · `explain(path, name)` · `fail(msg)`.

Because `explain` is available, an assertion can be **structural** rather than only
about a value — "this attribute is owned by a constraint that reads `hot`" is checkable, and
stays true when the number changes.

## Fidelity — what each tier can and cannot see

Introspection is available at every tier, but the tiers do not observe the same world.
Choosing wrongly is the most common way to conclude a bug does not exist.

The distinction is **not** headless vs. headful — most of this is headless either way.
It is whether a **browser engine** runs the program at all. In a *synthetic
environment* the runtime renders through its own backend in Node, with approximated
text metrics and no DOM, CSS or layout engine; `verify` uses it only where it finds no Chrome,
and says so. Everything else runs in **headless Chrome**, which is fully real.

| tier | how it runs | sees | **blind to** |
|---|---|---|---|
| **Extraction** (`?extract`, the crawl) | synthetic environment, cold boot, settle at t=0, fixed env | content, structure, reachable locations | everything below — by design: it is an oracle, deliberately environment-free |
| **`verify` rungs 1–3** | the source is read, nothing runs | parse, resolution, types | anything that happens when it runs |
| **`verify` rung 4** | **headless Chrome**, booted, nothing pressed | construction, settle, real text and layout on the first screen | input, and any screen reached by a press |
| **`verify` rungs 5–6** | **headless Chrome**, real input, driven clock, fixtures | behavior, geometry, motion, visual baselines | production-only artifacts (a minified or AOT bundle) |
| **A live page** (the Inspector, an agent over CDP) | a browser, the shipped app as a user gets it | everything above, plus accumulated state and real interaction | nothing — but it is the slowest and least repeatable |

Rungs 1–4 are the cheap gate: a second or two, run them constantly. But a class
of bug is *structurally invisible* to them — anything that only exists once pixels, CSS,
real fonts, or a bundler do. Real cases: a transparent overlay swallowing presses; an
element with `pointer-events: none` starving an app's pointer environment; a class
name minified out from under code that compared `constructor.name`. Each looked fine at
rung 4 and failed on a live page.

The rule of thumb: **state and causality through the bridge** (exact, cheap, no
ambiguity); **appearance through pixels** (rung 6 baselines, or a screenshot) — no query
will tell you the palette is wrong.

## From a Declare program — the `Inspect` service

A Declare program that is *about* another program (the Inspector itself) reads the same
surface as a body service, alongside `Focus` and `Keyboard` — a `{ }` body cannot
reach `window`, and should not have to:

```declare-fragment
rows: array = { Inspect.ready() ? Inspect.rows(app.open) : [] },
why:  object = { Inspect.explain(app.sel, app.selAttr) },
```

The host names the subject once (`setInspectionTarget`); everything else is a query.

## Cost

`inspect()` on a large tree is a big object — the desktop is ~600 nodes and ~1,950
constraint-owned attributes. Ask narrowly: `inspect(path)` on a subtree, `slots(path)` for one
object, `expand()` one level at a time. `stats()` is cheap and is usually the right first
question.
