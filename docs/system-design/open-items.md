# Open items — language, library, runtime

**Status:** register opened 2026-07-20. Each item is something a *program* could not
express, or expressed only by working around the platform. App-level bugs are not
here; they belong with their app.

Most were surfaced by building the Inspector (`inspector.md`) — a Declare program
mounted over another Declare program, which exercised overlay, identity, and
live-evaluation paths nothing else touches — and several were independently
re-derived from `desktop.declare`. Where two unrelated programs produced the same
workaround, that is said explicitly: it is the strongest evidence a register like
this can carry.

Narrative context and the session in which each was found lives in
`evals/reports/2026-07-09-language-learnings.md` §17–23; this file is the actionable list.

| ID | Area | Item | Weight | Status |
|---|---|---|---|---|
| L-1 | language | Structural collection change is not a reactive event | **high** | **largely addressed** (2026-08-25) |
| L-2 | language | No typed child collection → `any`-seams and dead guards | high | open — narrowed |
| L-3 | runtime | Component identity rides `constructor.name` | medium | worked around |
| L-4 | compiler | No fragment-compile entry point | medium | open |
| L-5 | runtime | A slot cannot be rebound, only bound once | medium | worked around |
| L-6 | language | `:field` on a cursor-less view yields null silently | medium | open |
| L-7 | language | Declared order is z-order and hit order | — | **RULED — document** |
| L-8 | language | Record/array literal illegal as a declaration default | low | open |
| L-9 | library | `TextInput.text` will not two-way bind to a plain attribute | low | open |
| L-10 | library | No `pointerEvents` attribute | — | **done** (this branch) |
| L-11 | runtime | Overlay app read its environment from a no-pointer host | — | **done** (this branch) |
| L-12 | tooling | `declarec` omitted the runtime body-services | — | **fixed** |
| L-13 | tooling | `appName` never reached the page title in AOT builds | — | **fixed** |
| L-14 | language | User `prevailing` needs a shared base class | low | open |
| L-15 | runtime | No bridge into an embedded child app | medium | **half done** (island bridge 2026-08-20) |
| L-16 | naming | `HeadlessBackend` means engine-less, not headless | low | open |
| L-17 | compiler | A shadowed name silently dropped a dependency | — | **fixed** |
| L-18 | library | A house component's themed self-chrome falls back silently | medium | open |
| L-19 | platform | Unknown URL parameters pass silently | — | **RULED — leave** |
| L-20 | language | Component-typed slots cannot be constrained (DECLARE2000) | **high** | **built** (2026-09-01): pointer slots; layout excluded |
| L-21 | compiler | Method calls resolve by NAME when the receiver is unknowable | high | **built** (2026-09-01) |
| L-22 | language | Datapath/record edges are untyped — the coercion tax | **high** | **built** (2026-09-01): typed data |
| L-23 | language | Plain `.value` property reads wire only the value slot | high | **built** (2026-08-30) |
| L-24 | compiler | The projection refusal (7001) could degrade to tracking | low | **built** (2026-09-01): ruled must-fix |
| L-25 | library | `Time` — wall-clock as a source component | medium | **built** (2026-08-29) |
| L-26 | language | `host = browser` marking for DOM-touching script files | — | **RULED — no marking; name the failure** |
| L-27 | compiler | Alias/closure reads silently dropped from static deps | — | **fixed** (6e13f2e3) |
| L-28 | data | Dataset persistence — IndexedDB-shaped (GH #23) | design | open |
| L-29 | compiler | Chain classification breaks at inner calls and computed-default segs | high | open — found building L-21 |
| L-30 | compiler | Method BODIES are never checked against their written return type | medium | open — found building typed data |
| L-31 | runtime | Layout↔author slot conflict: contained + one clear message across all 3 sites | — | **done** 2026-09-03 |
| L-32 | runtime | The Safari canvas-filter fallback ships in every build that draws (5.6 KB) | medium | open — revisit |
| L-33 | tests | Two app ladder rungs fail since v0.5.3 (docs R5, homepage R6) | medium | fixed 2026-10-27 |
| L-34 | build | A program whose script imports a module ships its bodies as text | low | open |
| L-35 | build | A page that hosts islands carries every capability, not its tenants' union | low | open |
| L-36 | tooling | The slim corpus gate runs by hand: no hook or CI runs it | medium | open |
| L-37 | language | A subclass cannot change, add to or replace a child it inherits | low | design — optional, not planned |

---

## L-1 — Structural collection change is not a reactive event · **high**

Adding, removing or reordering children does not wake anything. Attribute writes do.
So any list derived from a collection must be invalidated by hand.

**Evidence, from two unrelated programs.** `desktop.declare` bumps
`winSeq = winSeq + 1` in **11 places** so the Window menu, the ⌘-key registry and the
dock's minimised section re-derive. Writing the Inspector, the same workaround was
re-invented four more times without noticing — `openSeq`, `vseq`, `lineSeq`, and a
`tick` interval. Same shape, same week, no shared code.

It also forces a second wart: the deps-as-arguments idiom
(`windowItems(this.winSeq, app.frontWin)`) exists *only* so the extractor can see the
counter. The method never reads `seq`. A reader who tries to understand the parameter
learns nothing about the domain and something about the compiler.

**Not merely cosmetic.** This is the exact pattern (`array.push()` then
`array = array`) that PuruVJ's Svelte-5 write-up names as the *diagnostic symptom* of
compile-time dependency detection, and it is what pushed Svelte to runtime signals.
A sophisticated critic will read `winSeq` as proof the compiler is guessing.

**Candidate.** Do *not* abandon static extraction — it is what buys `?extract`, the
crawl, verification, and the Inspector's own `deps` list. Svelte kept a compiler and
made the data structures notify. Same move here: static extraction of *which*
collection is read, plus runtime notification on structural change. Eleven manual
bumps and the argument-threading idiom both disappear.

**Interim mitigation** (no language change): funnel every structural change through
one or two methods that bump the counter once, so 11 sites become 2.

**Update 2026-08-25 — largely addressed, from two directions.** `childViews` is now a
tracked (structural-cell) read, and `desktop.declare`'s windows became RECORDS in a
Dataset (windows-as-data): every `winSeq` bump site, `nudge()`, and the
deps-as-arguments idiom (`windowItems(seq, front)`, `seatCheck(...)`) are gone — the
consumers derive from the records (through the tracked `read`) and from `childViews`
walks. What remains of this item: the extractor still silently tolerates plain
`.children` walks in constraint-reachable code (see the NOTE in dep-extract's
classifyChain); with `winSeq` retired, that tolerance should become a refusal
pointing at `childViews` — the ruled follow-up (David, 2026-08-24).

## L-2 — No typed child collection · high

`wins.children` is `View[]`, so every subclass attribute is invisible and each read
goes through an `any` seam — which then invites a defensive guard.

**Evidence.** `desktop.declare` carries **11 accessor methods** that exist only for
this: `pathOf`, `isPlain`, `titleOf`, `isMin`, `ixOf`, `setIx`, `parkOf`, `homingOf`,
`setHoming`, `sizeOf`, `labelFor`. Look at what they guard: `dockSlot` is declared
`dockSlot: number = -1` and can never be null; `title: string = ""` can never be null.
The `!= null` checks and `"" +` coercions defend against the *type system's*
uncertainty, not against anything the program can produce — so each one teaches the
reader a false fact about the state space.

**Candidate.** A container declares what it holds (`wins: View [ holds: Window ]`), so
`children` is typed and the scaffold follows. Removes the seams, the guards, the
coercions, and most of the accessors at once.

**Available today, no language change:** most of the queried attributes (`title`,
`dockSlot`, `miniT`, `plain`) already live on the base `Window`; hoisting the three
stragglers (`appPath`, `forApp`, `homing`) would let ~8 of the 11 methods collapse to
direct reads. Keep the *names* (`isMin` reads better than `w.dockSlot >= 0` at nine
call sites); drop the defensiveness.

**Update 2026-08-25:** windows-as-data removed "the one cast"
(`wins.children as Window[]`) — the views resolve through typed `WinSlot.win` slots —
and the accessor count shrank with the records refactor. The general ask (a container
declaring what it `holds`) stands; the sharper modern form of this item is now
[L-22](#l-22) (untyped record edges), where the same disease costs more.

**Update 2026-09-29:** the windows are now the replicated instances themselves
(`classFor` builds each record as the class it names), so `windows()` is
`wins.childViews as Window[]` again — the cast this item asks the language to remove.

**Update 2026-09-01:** L-22's record half is BUILT (typed data — named schemas as
types). What remains of L-2 proper is the typed CHILD collection (`holds:`/childViews
synthesis) — narrower still now that record-shaped state is typed.

## L-3 — Component identity rides `constructor.name` · medium · worked around

`explain()`'s label, `inspect()`'s node kind, and `desktop.declare`'s own `appOf(w)`
dispatch all key off `constructor.name`. Under minification the runtime's `App`
becomes `Pe`, so the Inspector's tree read **"Pe"** for the root and labels read
`t.width`.

Name *shape* cannot discriminate: the calendar has a real two-letter class `Ev`,
indistinguishable from a minified `Pe`. The current workaround checks the property
**descriptor** — `instantiate.ts synthesize()` stamps authored names with
`Object.defineProperty` (non-configurable) while JS-inferred names are configurable.
It works; it is a trick, not a design.

**Candidate.** Stamp the authored component name on the instance (`$kind`) at
materialize time; have `inspect`, `explain` and anything else read that. Also retires
the stringly-typed `w.constructor.name == "ViewerWindow"` dispatch in the desktop,
which silently returns the wrong application if a class is renamed.

## L-4 — No fragment-compile entry point · medium

`compileExpr` is the runtime half only. The **compiler** rewrites free identifiers
(`width` → `this.width`, `app` → the root) before any body compiles, so a tool holding
only the runtime rejects the very spelling the language teaches.

**Evidence.** The Inspector's evaluate strip needed a hand-written `qualify()` that
re-does that rewrite against the live object — duplicated logic that can drift from
the compiler it imitates.

**Candidate.** `compileFragment(src, scope)` (spec: `inspector.md` §6.2) —
expression / assignment / binding / view-literal — returning `{ fn, deps,
diagnostics }` from the *same* free-identifier and dep-extraction path a `{ }` slot
takes. Wanted by any REPL, any live-editing surface, and any agent evaluating against
a running program.

## L-5 — A slot cannot be rebound · medium · worked around

`bindConstraint` refuses a slot that already has an owner ("already bound by …"), so
installing a constraint at runtime means calling `disown()` first. Correct for compile
time; but "replace this slot's constraint" is the central verb of live editing and has
no public spelling.

## L-6 — `:field` on a cursor-less view yields null, silently · medium

Documented behaviour (an unresolved `:path` is null) and correct inside a constraint.
In a REPL it is a lie: the developer cannot distinguish *the field is null* from
*there is no data here* from *you typo'd it*.

The Inspector now refuses both cases explicitly and lists the keys the record does
have — but it had to reach past the language to do it (`inheritedCursor` plus the
cursor record). The same ambiguity is silently present in every app.

**Candidate.** A strict read, a compile-time warning when a `:path` cannot exist on
the reachable shape, or an accepted ruling that null-means-absent is final and
tooling compensates.

## L-7 — Declared order is z-order and hit order · **RULED: keep, and state it**

**Ruling (David, 2026-07-20): the semantics stand.** Declared order *is* z-order in
the initial state; that is the language's model and it is defensible. The resolution
is **documentation and a clear statement**, not a language change.

Recorded because the diagnosis cost is real and should inform where the statement
goes. Two programs, one day:

- `desktop.declare`'s resize strips are unreachable on a **background** window: the
  first-click `veil` (`visible = { !active && … }`, raised last by `raiseChrome()`)
  spans the content area and covers them. Resize works on the active window; on an
  inactive one the press correctly only activates.
- The Inspector's column seam could not be grabbed because `whyCol` was declared after
  it. Same shape, unrelated code.

Both follow the rule exactly, and both are invisible where you would look: the
covering view is elsewhere in the file. It cost an hour and one **wrong bug report**
("resize is broken") before the veil was found.

**Therefore the doc statement should carry, not just the rule, but its two
consequences:** (a) a later sibling covers an earlier one for *hit-testing*, not only
for paint — that is the half that surprises; and (b) when chrome must stay above
subclass content, the base class has to re-assert order (`raiseChrome()` is the
desktop's name for it) — so the idiom is named rather than rediscovered.

**Tooling half (cheap, and not a language change):** the Inspector should answer
"what would a press here hit?" directly. It already has `viewAt`; surfacing it as a
probe turns this class of bug from an hour into seconds.

## L-8 — Record/array literal illegal as a declaration default · low

`open: object = ({ })` is refused, so state that wants to begin as an empty record
must default `null` and be initialised in `onInit`, and every reader needs
`|| ({ })`. Cf. `evals/reports/2026-07-09-language-learnings.md` §11, whose general object attribute landed;
this is its remaining edge.

**Re-hit 2026-08-25:** the desktop's `borns` side-channel (windows-as-data) needed
exactly this — `borns: object` with `onInit() { this.borns = ({}) }` — because a
`{ ({}) }` computed default would mint a fresh object per read. Twice-independent
evidence; the item stands.

## L-9 — `TextInput.text` will not two-way bind to a plain attribute · low

`text <-> app.entry` is refused (datapaths only). The diagnostic names the workaround
— derive down with a `{ }` constraint, deliver up in `onInput()` — which is good, but
"a field editing a plain attribute" is the common case in a tool, and the Inspector
ended up reading `this.text` in `onEnter()` instead.

## L-10 — `pointerEvents` · **done in this branch**

Did not exist. Overlay chrome, decoration and highlight layers all need it. Added:
`schema.ts`, `View`, `Surface`, DOM backend (canvas/headless no-op). Note
`evals/reports/2026-07-09-language-learnings.md` §5 ("a handler-less view is `pointer-events:none`") is the same
subject from the other side — the two should be reconciled into one stated rule when
L-7's documentation lands.

## L-11 — Overlay app environment source · **done in this branch**

A chrome/overlay app wired its environment to the **host element**, which carries
`pointer-events: none` by construction — so it never saw `pointermove`, `app.pointerX`
never updated, and every drag it owned silently did nothing (window drag, window
resize, both seams). Fixed with a `chrome` mount mode that reads the *window*.

General lesson, and it rhymes with §7 and §15: where an app's environment comes from
should be an explicit mount decision, not inferred from where it happens to sit.

## L-12 — `declarec` omitted the runtime body-services · **fixed**

The generated entry imported `runtime/dist/boot.js` but never `index.js`, where
`setBodyServices({ Focus, Keys, Themes })` runs. **Any** app whose `{ }` bodies name
`Themes`, `Keys` or `Focus` died at boot with `ReferenceError`; `desktop.declare` uses
both, so its production build did not run at all. One-line import, `+0.3 KB` gzip.
(The prewarm/static path was never affected — it boots through `host-client.js`.)

## L-13 — `appName` never reached the page title in AOT builds · **fixed**

The mirror lived only in `host-client.js`, which `declarec` output bypasses. Moved the
mapping into the runtime as `reflectAppName(app, served, reflected)` — one rule, two
hosts driving it. Deliberately wired into `renderProgram*` and **not** `mountApp`,
since islands mount through `mountApp` and an embedded child must never retitle the
page.

## L-14 — User-declared `prevailing` needs a shared base class · low

Verified: `prevailing` on a user class works, but only for readers that *extend the
declaring class* — a slot has to exist on every participant. A bare read from a class
outside that chain fails with DECLARE4001.

So the "descendant reads an ancestor's value" case (the dock's `hot` envelope, read as
`this.parent.parent.hot`) cannot use it without inventing a shared base. Available
today: give the dock and its citizens one. The language ask is prevailing slots
declarable against `View` from user code — what other systems call context.

## L-15 — No bridge into an embedded child app · medium

`bridgeFor` installs `window.__declare` for **top-level** apps only, and the Inspector's
`Inspect` service targets a single subject. So nothing can inspect *into* an island: a
live preview, or a real app hosted in a desktop window.

Two consequences, one of them commercial. The desktop hosts genuine applications in its
windows and they are opaque to the tool built to explain them — which is exactly where
integration bugs live. And the homepage's strongest available demo (the Inspector
explaining one of the page's own live panels) is blocked on it.

**Cost** is two parts, not three — see `inspector.md` §6.6. Targeting a child app is
small (`host-client` already keeps `box.__childApp`). The real work is **coordinate
mapping**: `at()` and the highlight rects live in the subject's root space, which for an
island is the box rather than the viewport, while the Inspector's pointer is
viewport-based. An offset threaded both ways — and if it is wrong the outline lands
somewhere plausible and false, which is the kind of error that passes a casual check.

## L-16 — `HeadlessBackend` names the wrong axis · low

The class is not "headless" in the sense everyone means — headless Chromium is headless
*and* a fully real engine. What it actually is, is **engine-less**: no DOM, no CSS, no
layout engine, approximated text metrics. The name invited exactly that confusion while
this register was being written, and it briefly put a wrong claim into
`operational/introspection.md`.

`SyntheticBackend` would say what it is, and matches the vocabulary the tool already
prints (`synthetic metrics`). Purely a rename; not worth churning on its own, worth
doing the next time that file is opened.

## L-17 — A shadowed name silently dropped a dependency in the extractor · **fixed**

The dep extractor **inlines** a constraint's reads through intermediate constraints —
a computed `{ }` default has no cell to subscribe to, so its formula's reads must become
the reader's. The decision of *what is a computed default* was keyed on the bare NAME,
with no regard for the receiver. An inner view declaring a name that also exists on the
app therefore captured every read of that name in the program — including `app.<name>`
inside the very default that defines it.

Reduced from the real case (the Inspector's pane seams, which would not drag):

```declare
App [ colA: number = 250,                              // written by the drag handler
    panes: View [
        colA: number = { Math.min(app.colA, parent.width - 340) },   // shadows it
        treeCol: View [ width = { parent.colA } ],
        ],
    ]
```

`this.root.colA` matched the name, so the default inlined **into itself**; the recursion
guard returned an empty summary, and what survived was `this.root.parent.width` — not a
path that means anything (`root` has no `parent`). The edge to `app.colA` was gone. The
handler wrote the slot, `panes.colA` re-derived because `parent.width` woke it, and every
consumer of `parent.colA` never re-ran. The panes did not move.

This was the nastiest failure mode in this register: **silent and wrong**, not loud and
absent. Rungs 1–4 passed, the app booted, the value visibly changed in the Inspector —
only the propagation was missing, which reads as "the drag doesn't work" rather than
"a dependency was dropped".

**Fixed** in `compiler/src/dep-extract.ts`: the inline decision now resolves the
RECEIVER to an element and inlines only if that element actually declares a computed
default of that name. `this` is the owner, `this.root` (and the `app.` spelling) is the
program root, `classroot` is the enclosing class root, and `parent` is the owner's parent
in the instance tree. Where the receiver cannot be resolved statically — `parent` inside a
class body names the *use* site, which varies per instantiation — it falls back to the
name-only test, so the change only ever narrows over-eager inlining. The same resolution
is applied when a default's own summary is built, which is where the self-inline happened.

Extracted reads for the case above are now
`panes.colA ⟵ ["this.root.colA", "parent.width"]` and
`treeCol.width ⟵ ["parent.root.colA", "parent.parent.width"]`.

Guarded by two cases in `test/dep-extract.test.mjs` — the shadowing case itself, and two
sibling elements declaring the same default name, each consumer inlining its own. The
Inspector carries the natural shadowing spelling again; the rename that worked around it
is reverted.

Still open, and worth doing separately: nothing refuses an impossible read path. A
residue check rejecting `root.parent` and friends at compile time would have caught this
from the other direction.

## L-18 — A house component's themed self-chrome falls back silently · medium

`TextInput` carries **self-chrome**: `text-input.ts` derives its own `fill`, `stroke`,
`cornerRadius` and `padding` from the prevailing theme, reading the v1 role names
`components-baseline.md` §5 rules — `surface`, `line`, `accent`, `textInputCornerRadius`. When the
theme does not carry a role, it falls back to a hardcoded constant:

```ts
bindDerived(this, "fill", () => tok("surface", 0xFFFFFF));
```

An app that hand-rolls a palette in its OWN vocabulary therefore gets a **white box** —
in a dark rendition, near-invisible text on white. Found in the calendar, whose palette
names roles `pageBg`/`cellBg`/`sectionBg`/`hairline` and never says `surface`. The
calendar uses exactly one house component, and it is the only thing that broke: the
failure is precisely at the seam between an app's private vocabulary and a component
expecting the house one.

The same anti-pattern as [L-17](#l-17): a missing input yields a plausible-looking wrong
value rather than a diagnostic. A theme is an untyped `object`, so an absent role and a
role deliberately left out are indistinguishable.

Latent in other programs on the same seam — none of these define the roles, and each is
one dark rendition away from the same white box:

```
calendar-sample    TextInput×2   surface=0  line=0
component-sampler  TextInput×3   surface=0  line=0
controls           TextInput×1   surface=0  line=0
desktop            TextInput×1   surface=0  line=1
```

**Not the fix applied.** The chrome is a *yielding* derive — `if (!isSet(this, "fill") &&
ownerOf(this, "fill") === null)` — so assigning `fill`/`stroke` displaces it entirely,
which is what `SearchField` did ("displaced by author nulls"). **Retired 2026-07-27:**
`SearchField` is gone from `library/` — it had exactly one instantiation (desktop's Help
menu, a focus fixture), and its whole delta over a bare `TextInput` was a capsule radius
plus a magnifier glyph. Worse, nulling the field's chrome to redraw it on a wrapper
*displaced the focus-reactive edge* along with it, so the wrapper's own header admitted
"focus shows as the caret." The lesson generalizes and belongs to the library charter: a
wrapper that displaces a component's derives to restyle it loses the behavior riding
those derives. The calendar now
styles its two fields in its own vocabulary (`fieldBg`/`fieldEdge`) and will move onto
the house rendition wholesale when it adopts the component library. There is no rawer
editable to reach for and none is needed: `TextInput` IS the base (`Editor` above it is
abstract), and displacement is the supported escape.

What should change:

1. **A component should declare which theme roles it reads**, so a theme missing one is a
   compile-time diagnostic rather than a white box. The roles are already ruled; nothing
   checks them.
2. **The fallback constants are the wrong shape.** A light-mode constant is not a neutral
   default — it is a guess that is wrong half the time. Refusing, or deriving from the
   App's `dark` intrinsic, both beat a hardcoded `0xFFFFFF`.

**Fixed alongside:** `focused` was maintained by the runtime and read by the house focus
edge, but absent from `EditorSchema` — so a component could style on focus and an author
who displaced that chrome could not. Now declared, and the calendar's fields render their
own focus edge with it. Also `dom-backend.ts` now sets `color-scheme` on the editable
element from its resolved fill, so the chrome only the BROWSER draws — the scrollbar in a
multiline field, the selection highlight, the placeholder, autofill — follows the field's
own background instead of rendering light inside a dark box.

## L-19 — Unknown URL parameters pass silently · **ruled: leave it**

A mistyped platform flag loads the app and does nothing — a typo is indistinguishable
from not passing the flag at all. Two things were considered and both declined.

**No aliases (David, 2026-07-20).** One word per thing. Accepting a near-miss teaches
that near-misses work generally, which is a worse contract than a flag that plainly does
not exist. The Inspector's flag is now spelled **`?inspector`** — the one word, matching
what the tool is called everywhere else — and `?inspect` is simply not a flag.

**No strict checking, for now (David, 2026-07-20).** Erroring on unrecognized parameters
looked tenable on paper: the top-level query string is entirely platform-owned. Verified
— a top-level app's `app.env` is `{}` no matter what the URL carries; `env` is the
*embedding* environment and arrives only through an island's slot spec
(`data-declare-slot="run:name|k=v&k=v"`, host-client.js), which is how the desktop passes
`program=` to a hosted Viewer and `base=` to a hosted Calendar. No app reads the query
string at top level, so there is no app namespace for a checker to collide with.

It was declined anyway, and the reason is the good one: **the obvious scoping does not
hold.** The plan was strict in development and silent in production, on the grounds that
the flags presuppose a compiler or the dev server and mean nothing in a `declarec`
artifact — and that a deployed page must tolerate `?utm_source`, `?fbclid`, `?gclid`,
which every shared link picks up. But you may perfectly well want to run a **development**
page with a tracking parameter attached before switching to a production build. The
dev/production line is not the same line as the platform/foreign-parameter line, so
strictness in dev would refuse legitimate URLs. Too much change, and the unknowns bite
later.

If it is ever revisited, the shape that would work is a **single registry both the reader
and the checker consume** (the one-source/many-consumers discipline `tools/internal/ops.mjs`
already uses for procedures), plus an explicit way for an app to *declare* the parameters
it reads — which is also what would make them typed and reactive instead of a stringly
lookup. Same medicine as [L-18](#l-18). For the record, the surface today is 15 keys read
across four layers:

```
?inspector            inspector-boot.js
?render               serve-core.js · boot-uniform.js
?viewer ?debug ?profile   server (index.mjs, serve.mjs)
?extract ?build       tools (ops.mjs)
?segments ?file       prewarm.mjs
?src ?mode            boot-extract.js · boot-source.js
?etag                 boot-uniform.js
?backtrace ?lzbacktrace ?lzprofile   (legacy/debug)
```

plus one **non-keyed** form any future checker must not misread: the launcher's bare
path, `index.html?apps/calendar` (boot-uniform.js `launchTarget()`), positional and
distinguished by a `/` before any `=`.

## L-20 — Component-typed slots cannot be constrained (DECLARE2000) · **high**

`forApp = { app.launcher.files }` is refused: "a component slot takes a member or
null — constraining it is not yet surface." The ruled interim idiom (2026-08-25):
**ids flow through constraints, nodes are stored only by assignment** — and it works,
but its cost is visible in `desktop.declare` as the *accessor farm*: `DockIcon`/
`AppGlyph` hold an `appId` string plus an `ap()` resolver, and `Launcher` carries six
near-identical attribute-returning accessors (`hue1Of`, `hue2Of`, `glyphOf`,
`gsizeOf`, `drawnOf`, `labelOf`) that exist only because a constraint may read an
attribute *through a method that returns it* but not off a returned node (see L-24).
An independent cold read (2026-08-25) called this "pure ceremony; in any conventional
framework you'd pass the object." The application-as-node pattern — now the house
model-layer idiom — runs into this on day one.

**Built (2026-09-01; DT: "why *not* fix L-20?").** Not a semantics change — both
halves already existed (slots hold node references via assignment; `{ }` computes
values); only the combination was refused. The `{ }` now computes WHICH existing
node a component-typed slot points at: a pointer, re-derived like any value —
never creation, never ownership; repointing tears nothing down. The ONE slot
kept member-or-null is `layout` (a layout ATTACHES — kernel lifecycle, not a
pointer; check.ts gates on `type.of === "Layout"` with its own message).
Correctness rule, enforced in dep-extract: reads THROUGH a node-typed slot keep
the SLOT as their wired edge and take the `~dynamic` sentinel for the rest — a
prewired edge would pin the PREVIOUS node's cells across a repoint (NODE_SLOTS,
name-keyed over program classes + builtin tags; the arm sits BEFORE the
computed-default inline, which would otherwise silently drop the tail — L-29's
shape). Note: a DECL-form pointer slot (`ap: Doc = { … }`) is a computed
default — per-read evaluation, no cell of its own — which is exactly right for
a pointer: always fresh, liveness through the reader's tracking. The desktop is
the proof: DockIcon/AppGlyph carry `ap: DesktopApp = { app.launcher.byId(this.appId)
?? app.launcher.files }` (total — the transient first-settle read before a
replicated row's id lands must not throw) and every face/hue/glyph/dot read goes
through the slot. Pins in dep-typed: repoint wakes; the NEW node's cells are
live after; the OLD node's no longer stir.

## L-21 — Method calls resolve by NAME when the receiver is unknowable · high

Typed residence exists (the 2026-08-20 `open` collision fix): a resolvable receiver
gets exactly its class-chain's method. But an *unresolvable* receiver falls back to
following **every same-named candidate in the merged source** — so declaring an app
verb can change the analysis of unrelated library code. Re-hit verbatim 2026-08-25:
a `DesktopApp.open(v)` verb re-collided with the combobox's `open()`, resurfacing the
phantom ".start() unresolved [in included library source, line 1245]" — with the
position misattributed into the prelude (the file:line rebaser fix exists in the
declare-ben tree and arrives with its merge). The desktop now documents "the verb is
`launch`, not `open`" as a trap comment, which is the wrong place for that knowledge
to live.

**RULED (DT, 2026-09-01): adopt TS semantics, no deviation.** Method calls have
exact OOP/TS resolution and the TS compiler ships in every configuration (the
in-browser compile included) — the deviation was never a design, only an artifact:
the extractor uses TS's parser but not its checker, and grew its own receiver
resolver with a by-name fallback. The fix: extraction resolves a call the way TS
does — the receiver's static type from the typecheck's own `ts.Program` → that
class chain's method (plus same-family overrides, the standard sound closure);
a receiver TS types as `any` is genuinely unresolvable and takes the `~dynamic`
sentinel to the tracking path — no unions, no followed strangers, no phantom
errors. Engineering shape: share (or query) the typecheck's program from the
extractor instead of running an independent text pass. Interaction: L-22's typed
records shrink the `any` receivers, so static resolution widens as it lands.

**Built (2026-09-01).** `typecheckBodies` keeps its `ts.Program` and returns a
TYPE ORACLE beside its errors; `compile()` threads it into `annotateProgram`.
The extractor's unknown-receiver arm asks the oracle — it locates the call in
the check-block's own AST (position mapping is line-keyed by each body's `{`,
immune to the datapath/type-strip splices) and hands back the receiver's
static type — then follows ONLY that family: the declared class through the
extractor's chain plus the OVERRIDE CLOSURE over its descendants, or the exact
instance method by its body's brace. A receiver TS types `any` takes the
`~dynamic` sentinel to the tracking path. The all-candidates union — and the
single-candidate and name-keyed fallbacks — are deleted: no stranger's body is
ever walked, no phantom can leave its family. Pins in dep-typed (a CAST
receiver wires its family and provably not the stranger's; an `any` chain goes
dynamic and stays LIVE through tracking). Desktop: 439/462 wired, unchanged;
corpus 42/42; compile cost unchanged (~1–2% checker queries on an
already-run program). REACHABILITY, learned while building: with typed
signatures (params can't be untyped), the alias door (L-27), and the
param-lenient tier, the arm's real customers are cast receivers, chains
through object/record members, and indexed receivers — class-body `parent.*`
calls are refused earlier by the resolver. Two ADJACENT breaks discovered en
route are filed as L-29, not silently absorbed.

## L-22 — Datapath and record edges are untyped — the coercion tax · **high**

Every replicated read pays it: `"" + (:id ?? "")`, `Number(:ix ?? 0)`,
`!!:hasKids` — dozens of sites in `desktop.declare` alone — and record-shaped state
(`pendingItem: object`, the window records, `props as Record<string, unknown>`)
crosses every boundary as an untyped bag. The independent cold read named this one of
the two things "the platform should fix" ("TypeScript being placated rather than
used"). The machinery half-exists: a `DataSource.schema` already type-checks `:path`s
against a declared shape at compile time. Records built *in the program* (windows-as-
data rows, launcher rows) have no way to declare a shape at all, and datapath reads
without a schema default to stringly-null.

**Candidate.** Declared record shapes (`type WinRec = [ id: string, cls: string, … ]`
or schema-on-Dataset made ergonomic for program-built data), with `:path` reads typed
from them — retiring the `""+` tax and the `!`/cast escapes in one move. Related:
component-typed attr reads scaffold as `T | null` even where provably fed
(`activeApp!`).

**Built 2026-09-01 — TYPED DATA (DT's ruling: "the whole language uses the same type
system; dataset schemas are limited but they are a proper subset").** The elegant form
ran the subset relation forward: a `schema Name [ … ]` top-level declaration IS a type —
projected as an ambient TS interface (scaffold), resolvable in decl type positions
(`sel: Task? = null` → record kind, data-flagged), legal in method signatures and as a
field of another schema (refs resolve by reference, so recursion is free), extended
with literal unions (`status: "open" | "closed"` — JSON can say it, so the subset can).
A dataset declares its document by type (`schema = [ tasks[]: Task ]`, `schema = TaskDoc`,
or `schema = Task[]` for a bare-array response) and its `.value` NARROWS to the document
type in every `{ }` body — the `as Task[]` casts retire at the source, and `t.don` dies
at compile with the field named. The runtime enforces the same declaration at arrival,
at the embedded body, and now at the VERBS (`set`/`insert` refuse a non-conforming write
with the pointer path; extras still pass — permissive by design). One namespace of type
names: a schema/class collision refuses. What remains open here: `{ }`-body `:path`
ISLANDS are still unchecked/untyped (the attribute surface is where paths concentrate;
schema-check's honesty-of-scope note), and a `:`-path cannot begin with an array
selector, so a bare-array document replicates only through a derived wrapper. Guide
ch. 9 "Schemas — the shape you rely on, declared once" is the teaching surface (with
the enforcement map as its closing table); pins in dataschema/databinding tests.

**Round 2 (2026-09-02, after the fresh-eyes review + DT's rulings):** number-literal
unions (`col: 0 | 1 | 2` — JSON Schema's answer over JTD's strings-only); the `<->`
SCHEMA FLOOR (the edit session commits the draft READ AS the field's declared type —
"42" lands as 42; an unreadable draft is an invalid session, never a thrown write;
boolean/record/array `<->` targets refuse at compile naming the right tool); the
PRODUCER'S WALL (`contents` on a schema'd derived dataset checks against the document
type at compile — the runtime guards data the program didn't construct, the compiler
guards data it did); seven crossing diagnostics naming their rewrites (TS array
spelling, type-suffix `?` both directions, field defaults, methods-in-schema,
schema-extends, schema-as-tag). Related gap FILED below as L-30.

**Round 3 (2026-09-02, second fresh-eyes review + DT's rulings):** SCHEMA-TYPED SLOTS
ARE LIVE past their identity — the L-23 tracked-view rule extended: a record slot's
tracked reader gets the tracking view, so `app.sel.title` in a { } wires the record's
region cell and a verb write wakes it (the review's stale-view finding, killed at the
root; raw normalizes on assignment, the Dataset.value push pattern). Verbs RULED
permissive on undeclared keys (JSON culture; the trap documented in the guide's verbs
paragraph along with the thrown-refusal semantics). The enforcement map moved to the
chapter's end. NAMED NEXT INCREMENTS of the shape grammar, in standards order (both
JSON Schema and JTD carry them): tagged record unions (`discriminator` — the one
essential composite), dynamic-key maps (`values`); DEFERRED BY RULING: literal unions
on attribute/parameter types (schema-only today), compile-checking literal verb
writes; a JSON Schema/OpenAPI → `schema` import tool is the noted interop seam.

## L-23 — Plain `.value` property reads wire only the value slot · high · **built 2026-08-30**

`{ list.value.wins.length }` compiles, works at boot, and **goes silently stale**
under `insert`/`removeAt`/`move`/`set` — mutations wake region cells, which only the
tracked accessors (`:path`, `read([…])`) subscribe to; a plain JS property chain
wires the `value` slot alone, and mutation never replaces `value`'s identity. Found
building windows-as-data (the desktop's `recs()` must read
`list.read(["wins"])`, and says why in a comment — again the wrong home for the
knowledge). Same silent-staleness family as L-17/L-27, and the extractor can SEE the
`.value.` chain statically.

**Built (2026-08-30, GH #15):** the spelling is CORRECT now, not warned about.
`Dataset.value` hands TRACKED readers a memoized proxy of the tree
(data.ts trackedView, via the new `AttrSpec.tracked` hook — `live`'s dual):
each property step tracks the same per-key region cell `read([…])` uses, nested
containers proxied lazily; untracked readers (handlers, methods) keep the raw
tree, so structuredClone and identity checks are untouched. bind.ts routes
`.value.`-shaped deps to the tracking path (region cells are recreated with the
value; fixed prewired edges cannot follow them). Boundaries unwrap (RAW symbol):
toCursor — so `datapath = { d.value.rss.channel }` still resolves — and the
verbs/value-push, so a tracked view is never stored. Null guards keep their
meaning (`value != null ? … : -1` never collapses — the reason the .read()
rewrite option was rejected). Pins in databinding.

## L-24 — The projection refusal could degrade to tracking · low · sketched

**Built (2026-09-01; DT: "an immediate must-fix, that's pretty glaring").** The
7001 projection refusal (opaque return / unresolvable argument, read through) is
retired: such a constraint takes the `~dynamic` sentinel to the tracking path,
where the real read is observed each run. Statically nameable projections keep
the wired path (the join still wires `pick().hue` when pick's returns are
paths). The desktop's accessor farm — hue1Of/hue2Of/glyphOf/gsizeOf/drawnOf/
labelOf — is DELETED; `byId(id).hue1`-shaped reads (find over roster) are legal
and live. Desktop wiring: 428 of 464 static (was 439/462 — the delta is the
through-slot reads, honestly on tracking). Pins in dep-typed (opaque find, live)
and dep-projection (the old refusal pin flipped to the new contract).

## L-25 — `Time`: wall-clock as a source component · medium · **built 2026-08-29**

Any `{ }` reading `new Date()` / `Date.now()` is a stopped clock: an ambient read
with no cell behind it evaluates once and never again (same anatomy as
`Math.random()` in the tilt egg). The desktop's hand-rolled `Clock` node is the
worked example of the correct shape — ambient state sampled by a node that owns
cells. Design settled in discussion (David, 2026-08-26):

- **A source component, cadence in the declaration**: `Time [ every = minute ]`,
  with `frame | second | minute | hour | day`. The calendar tiers are
  **calendar-aligned flips** (aim at the next boundary, not an interval) — correct at
  the flip, drift-free, sleep-safe. No arbitrary periods: those are timing rules
  (`setTimeout`) by doctrine.
- **`every = frame` unlocks `time.now`** (revised on David's push-back, 2026-08-28 —
  the first design wrongly banished this to Heartbeat): wall-clock ms at display
  cadence, riding the one shared clock, ticking only while subscribed and visible.
  It exists because *derivation from the current time* is not integration — a
  stopwatch readout, a countdown, progress toward a deadline are pure functions of
  `now` (`text = { fmt(time.now - app.startedAt) }`), and forcing them through a
  Heartbeat accumulator makes an integrator imitate a formula. The three-way split,
  keyed to the shape of the dependence: derive from **Time** when the value is a
  pure function of the current time; integrate with **Heartbeat** when the next
  value depends on the previous; declare a destination with **Spring/Animator**
  when it is motion. (`x = { time.now * v }` as motion remains the taught
  anti-pattern — a teaching line, not a withheld primitive.)
- **Live getters** for the facts (`clock.minute` computes from the ambient clock at
  the read), so a handler read is always fresh regardless of subscriptions — no
  demand-dependent freshness, no magic. Demand controls only whether the alarm is
  armed (idle-zero thrift, zero observable semantics). The demand-*inferred*
  cadence variant was considered and rejected: a source's declaration must state its
  subject.
- **Surface, settled 2026-08-29 (David: "I buy this")** — `tick` (not `every`; a
  noun, pairs with `onTick`) · `running` · the facts `now` (the instant, epoch ms)
  and `year month day hour minute second weekday` (numeric, local zone —
  Temporal's Instant/PlainDateTime split) · `onTick(dt)`. **Numbers, never
  strings**: no `text`, no `dayName` — formatting and localization are the app's,
  as a subclass attribute (`class DesktopClock extends Time [ tick = minute,
  text: string = { new Date(this.now).toLocaleTimeString(…) } ]` — legal and
  reactive today, since `now` is the tracked input and `new Date(value)` +
  `toLocale…` are pure projections). `onTick` stays on Time (sources fire on
  themselves, like Keys/EventStream). Visibility: the PAGE hidden pauses Time
  (idle-zero; facts refresh and `dt` clamps on return); a merely hidden VIEW does
  not (visibility gates layout and input, never derivation — an author who wants
  the pause writes `running = { this.visible }`).
- **Heartbeat folds in** (David, 2026-08-29): it is exactly `Time [ tick = frame ]`
  through the handler door; `running`, the dt clamp, the three-throws auto-stop,
  and DECLARE4006 transfer verbatim, and `onTick` on a calendar tier gains the
  "when the minute turns" event that had no spelling. A rename, not an alias
  (L-19); its docs sweep (declare.md §10, guide 14, concepts.json, Heartbeat.md)
  rides the build.

Companions: a compile-time warning for `new Date()`/`Date.now()`/`Math.random()` in
`{ }` bodies (the DECLARE4006 family — "this reads the ambient world; derive from a
Clock, or from a seed"), and optionally a prelude `rand(seed, key)` so the pure
seeded-random idiom reads as one call instead of inline mulberry32.

**Built 2026-08-29** — `runtime/src/time.ts` (Heartbeat retired across the corpus): a
Node component on the GENERIC construction path (registry `TAGS`, like `Node`), which is
what lets it carry declarations and be subclassed — the source path would have sealed
both; the facts get an `AttrSpec.live` hook (attributes.ts) so an untracked read samples
the real clock while a tracked read keeps the slot's contract; the clock protocol lives on
a delegate ticker because `tick` is the attribute. DECLARE4006 (`onTick` ignoring `dt`)
is judged only at `tick = frame`; DECLARE4007 warns on `Date.now()` / `new Date()` /
`performance.now()` inside a `{ }`. NOT built: the `Math.random()` arm of that warning and
the `rand(seed, key)` prelude — the desktop's tilt egg samples `Math.random()` in a `{ }`
on purpose (a fresh roll per toggle), and a warning there needs the prelude to point at.

## L-26 — `host = browser` for DOM-touching script files · **RULED 2026-09-02: no marking; name the failure instead**

A `script [ "file.ts" ]` that touches the DOM runs on exactly one renderer; nothing
marks that fact or protects the canvas/native paths from it. Deferred from the
2026-08-24 script/module ratification.

**Ruled (DT): nothing — no tag, no lint.** A tag's only honest reader is a build
refusal, and a refusal that depends on voluntary confession is weaker than a failure
that names itself: an UNTAGGED DOM-touching file would behave exactly as today, so
the protection covers only authors diligent enough not to need it. The sanctioned
repair is the DIAGNOSTIC: when script evaluation or a script call throws a
ReferenceError naming a known browser global (document/window/navigator/…) on a
host that has none, the error re-says itself with the file and the fact — "this
script touches browser APIs; this host has none; feature-detect with `typeof
document`, or keep browser-only script in browser-only programs." Repair pending
(small; the script-eval and handler/constraint error paths).

## L-27 — Alias/closure reads silently dropped from static deps · **fixed** (6e13f2e3)

The L-17 family's biggest member. `const a = roster.find(…); a.running` and
`team.filter((p) => p.online)` produced reads the extractor could SEE but not NAME as
static paths — and dropped them silently, so a prewired constraint missed the edge
forever. Found as the desktop's vanished running-dot (caught only by the R6 pixel
gate); the records-array design it replaced had been *load-bearing* precisely because
array replacement is a directly-read wake. Fixed with the `~dynamic` sentinel: such a
body is marked dynamic, flows up the summary graph, and the constraint stays on the
runtime-tracking path where every one of those reads is live — the seam the module
header always reserved for "genuinely dynamic reads". Pinned three ways in
`test/static-constraint.test.mjs` (find-alias wakes; iterator-closure wakes; a pure
projection off an alias *keeps* the static path). Measured cost: ~8% of each large
app's constraints move to tracking — exactly the ones that were stale before.

## L-28 — Dataset persistence, IndexedDB-shaped · design · GH #23

The offline-notes request (ultrasaurus, 2026-08-19): a persisted Dataset should serve
its last-known value at boot, independent of any fetch resolving. The issue's four
design questions are the right ones and the data round starts from them: (1) single
value vs keyed COLLECTION (a notes store keyed by filename, secondary index on tags —
IndexedDB-shaped): which is `persistence`'s unit? (2) offline-first read at boot;
(3) WRITE DURABILITY before a same-tab navigation — an awaitable commit, not
fire-and-forget; (4) graceful degradation where storage itself throws (private
browsing, quota) as a documented, handleable state, not a defensive wrap. localStorage
is ruled out by the mirror case (~5–10MB cap). Interim path, verified 2026-08-30: a
`script [ "store.ts" ]` module is plain bundled TypeScript outside the { }
host-global rule — an app keeps its own IndexedDB mirror there and feeds a Dataset
from handlers (the teach hints for localStorage/indexedDB now say so).

## L-29 — Chain classification breaks at inner calls and computed-default segs · high · found 2026-09-01

Two `break`s in the extractor's seg loop cut a chain short, discovered while
probing L-21's oracle (both PREDATE it; the oracle made them visible):

1. **Inner call**: `a.b().c()` classifies `b()` and stops — `c()` is never
   recorded. The call-RESULT receiver family therefore never reaches method
   following at all; it rides the PROJECTION JOIN (`pick().titled()` wires
   pick's return paths joined with the tail — `a.titled`/`b.titled` — so the
   conditional's INPUTS are live but titled's own body-reads are not: a
   `label` change does not wake). The join is a designed approximation, but
   now that the oracle can TYPE a call result (the checker knows
   `pick() -> Doc`), extending classification past the inner call would make
   these fully wired — the door L-21 opened.
2. **Computed-default seg**: a chain THROUGH a `{ }` declaration default
   (`bag: object = { … }` read as `bag.x.open()`) inlines the default and
   `break`s — everything past it is silently DROPPED, reads and calls alike.
   That is the L-17 silent-family: no error, no dynamic sentinel, a
   permanently stale edge. Probed live 2026-09-01. The narrow fix: on a
   computed-default seg with a longer tail, add the `~dynamic` sentinel
   instead of breaking clean — honest tracking rather than a dropped edge.

## L-30 — Method bodies are never checked against their written return type · medium

Found 2026-09-02 building typed data's producer wall: `f() -> number { return "x" }`
compiles clean — for EVERY return type, not just schemas. The method's check-block is
emitted without a return annotation (the scaffold header's §R5 note), so the written
`-> T` binds callers but never the body. The typed-data chain is still closed at the
CALL SITE (`contents = { app.mk() }` checks mk's declared return against the document
type), but the body-vs-signature seam is open. **Candidate:** annotate the emitted
check-block function with the written return type — one line in emit(); the cost is a
corpus sweep, since any existing method whose signature lies would start (correctly)
erroring.

## L-31 — Layout↔author slot conflict · **half done** 2026-09-02

Found via a field report's secondary note (a market-map storm). DUG IN and ruled:

**Non-uniform boxes are NOT the bug.** They are SUPPORTED by design (layout.ts header:
"shape may vary per child — a Spacer carries its flexed size, a plan-shared child its
width, a plain sibling only its position"). The corpus's own MasonryLayout relies on
it; a uniformity check at install() breaks weather at R4 (tried, reverted). The
report's "non-uniform is illegal" inference was wrong.

**The real bug: a layout claiming a slot its CHILD authored** (`width = { … }`), thrown
UNCONTAINED. Discovered mid-settle on a shape-driven rearm it re-fired every reactive
wave (365× in the streaming app). RULED: a layout↔author slot conflict is resolved in
the AUTHOR's favour — the layout leaves that slot to its author, arranges the rest, and
reports ONCE (dedupe per child+slot), never a settle-aborting throw. End state is
unchanged (the throw fired before the layout claimed, so the author always kept the
slot) — only survivable. `ignoreLayout = true` stays the blessed geometry opt-out.
BUILT (layout.ts install() pre-filter + reportConflict); pins in components +
unit (#16).

**RESOLVED 2026-09-03 (DT: keep it comprehensible via good errors, not a behaviour
rework).** The boot-direction STATIC conflict stays a throw (fail-fast on a
statically-visible mistake); the rearm/dynamic direction stays contained (don't wedge a
running app). What was missing was CLARITY: all three surfaces — the layout's own claim
(reportConflict), the general one-owner guard when an author binding installs over a
layout claim (attributes.ts own()), and a direct write to a layout-owned slot (the
setter) — now speak ONE wording via `layoutConflictMessage` (errors.ts), naming the
LAYOUT as arranger, the child+slot, position-vs-size, and the resolution (let the layout
do it, or `ignoreLayout = true`). Layout claim constraints carry `arrangedBy` (reactive.ts)
so the general guard/setter recognize a layout owner — message-only, no behaviour change.
COMPILE-TIME detection investigated and DECLINED: `place()` is arbitrary runtime code, so
which slots a layout claims per child is unknowable statically without a declared policy
attribute (not worth the contortion). Pins in unit + components.

## Production error codes — **built 2026-09-04**

Not a register item but a ruling worth recording, since it changes what a shipped app
says. DT: "React made a different decision, can't be substantially different. This is
just normal." Correct — and Declare was better positioned than React, because the
diagnostic register (`DECLARE####` + `declare-help <code>`) already existed; this
extends it to RUNTIME errors in production only.

**Ruled and built.** A production build replaces each `DeclareError` / `[Declare]`
message's static prose with a code: `[Declare E3A14CE] /nope/deep, '/nope' is missing`.
Throw, position and every interpolated VALUE survive — only the sentence goes, and
`declare-help E3A14CE` returns it. Dev is untouched (dev server, live-compile pages, mac
runtime, tests, `--debug`). Codes are content hashes of the message skeleton: no
registry, no per-site tax, a reworded message gets a new code.

**Scope was measured, not assumed.** check.ts (129 sites) and parser.ts (37) never ship —
production already stubs them — so the real target was ~114 runtime sites, 9 KB raw. The
strip is anchored to two CONSTRUCTORS rather than to prose-shape, deliberately: widening
by shape would put a user-renderable string (a `DataSource`'s `.error`, a plain `Error`)
one heuristic away from being coded. Message-builder returns (`layoutConflictMessage`)
are consequently NOT coded — a known, accepted gap worth ~1 KB; closing it means coding
at the builder, which is a bigger change than it is worth today.

**The trap, recorded in the code:** the esbuild plugin must be registered LAST. Ahead of
the `slim-*` stubs it fed esbuild the full `check.js` a stub was about to replace and the
bundle GREW 14 KB. Result: 86.1 → 84.6 KB on the calendar.

## discover.fm field report — **dispositioned 2026-09-04**

The first non-trivial app anyone built in Declare against a real external API
(discover.fm's AppSync GraphQL; 837 lines against ~48k for the matched React slice).
Three reports on DT's desk: REPORT.md, LOG.md, DESIGN-DIFF.md. Every finding was
reproduced here before it was believed.

**Fixed.**
1. **Call-site type arguments were never stripped.** `gqlRequest<{ items: Track[] }>("q")`
   passed all four static rungs and then died in the browser — `<` parsed as less-than,
   the type's names evaluated as variables. strip-types handled `as T`, `<T>x` and `x!`
   but not `f<T>(…)` / `new C<T>(…)`. The report's most expensive finding by a wide
   margin.
2. **DataSource grew `headers`.** Without them the declarative primitive could not reach
   any API-keyed or token-authenticated endpoint at all, so the whole port fell back to
   hand-written `fetch()` in a script block and re-declared the lifecycle by hand, once
   per screen. Reactive record, merged over the source's own Content-Type; an EMPTY value
   is not sent, which makes `Authorization: t ? "Bearer " + t : ""` the entire
   conditional-header story.
3. **DECLARE4008** — a `shows` name no initial `location` can equal. Their app rendered
   `display:none` forever, silently. Narrowed to the true invariant ("nothing at all is
   visible on a cold load"), so birds — whose ungated shelf IS the empty address — stays
   quiet. I had it warning on birds first.
4. **Literal unions in every type position.** The report found `status: "idle" | "loading"`
   legal as a schema FIELD and refused as an ordinary declaration — the same closed set
   sayable about data and unsayable about the state derived from it. Now sayable in
   declarations, parameters and returns, with members enforced at both ends. (Reviewer #2
   flagged this before the port did; two independent hits is the signal.)
5. **The two type resolvers are now ONE.** checkDecl and the typechecker's assignTypes
   carried parallel resolution chains; a type taught to one and not the other fell to
   assignTypes' `t === null` arm, was emitted `readonly … : any`, and made every
   assignment report *"read-only — a fact the component maintains"* — a diagnostic
   blaming the wrong thing entirely. `resolveWrittenType` is the single home now.
6. **verify's verdict names its own limits.** Rungs 1–4 run in a synthetic backend;
   verify.md said so and the verdict line did not, and the verdict is what an author
   reads. A clean R4 now prints what R4 cannot see.

**Declined.** *Image optimization* — DT: "hardly the job of a front end language." Next
owns it because Next owns the server; a CDN/asset pipeline is the right layer.

**Was filed open, then refuted — "no code-splitting".** Their report says a heavy
dependency (Clerk) must tax every screen because `?build` emits one artifact, and I
accepted it. DT pushed back: a `DOMIsland` can load content on demand, and the bridge is
bidirectional. He was right, and the evidence is unambiguous — an island's interior is
foreign by construction, so the dependency was never Declare's to ship. **The boundary
already exists; it is the one place the language deliberately stops.** Three patterns
work today, verified end to end:

  · a small static loader in the slot + an `external` FACT the loader `observe`s — the
    app states *this screen is showing* and never names the SDK (measured: the cue flips
    on navigation with no imperative call). This is the idiom.
  · the same loader driven by `post()`, when the cue is an event rather than a state.
  · a dynamic `import()` in a `script { }` — compiles, survives buildProduction as
    script text, and genuinely executes on demand (verified: a module fetched at call
    time landed its export in Declare state).

**The real finding was a documentation failure**, and its cause is structural: ch.18
introduces `DOMIsland` at line 92 and the bridge that makes the loader pattern possible
at 153, and never connects them. A careful reader can read both and conclude it is
impossible — this one did. Closed by a new ch.18 section, *A tenant that loads itself*,
placed at the END of the bridge section where the reader has just met `observe`/`post`.

**Self-review (2026-09-04, on DT's suggestion after a model change) — what the tests
had not caught.** Reading the diff rather than trusting the green run found four things:

  · **DECLARE4008 would not have fired on the report's own bug.** The "is any root child
    ungated?" test counted a `Dataset` or `Time` at root as the visible screen — and every
    real app keeps data at root. Now only a VIEW-descended child counts (class chains
    resolved through `program.classes` to a built-in, then `descendsFrom(…, "View")`).
    Pinned. The lesson generalizes: a diagnostic's pin must include the shape of the
    program it was written for, not a minimal one.
  · **The authored-union predicate was scattered.** `name.startsWith('"')` in four files
    and a bare `split("|")` in two, right after I had made a point of "one home" for the
    resolver. A member containing `|` broke both. Now `isAuthoredUnion` +
    `parseLiteralUnion` (quote-aware) in value.ts, used everywhere. Pinned.
  · **"Literal unions in every type position" was an overclaim.** NUMBER unions (`col: 0 |
    1 | 2`) are schema-field-only; a declaration fell to "expected a type name, got '0'".
    Now refused by name, and the guide says *string* literal union. Extending it means
    widening the enum AttrType's `tokens` to `(string | number)[]` — 32 consumer sites
    across 9 files — filed below rather than done inside a review.
  · A dynamic-import-of-bare-specifier warning was considered and NOT built (DT:
    superfluous once the better path is documented; and it would fire on legitimate lazy
    initialization).

**Filed — number-literal unions on declarations and signatures.** Cost above. The
asymmetry the report hit, at a smaller scale; two independent hits would make it worth it.

**The rule that settles spelling without foreclosing anything — "spell a member the way
its declaration spells it."** `Axis` declares `y`, so `axis = y`; a literal union declares
`"idle"`, so `phase = "idle"`; and a program-level `enum Phase [ idle, loading ]`, if one is
ever built, would declare `idle` and take tokens like a built-in. I had first stated the
rule as "the language's vocabulary is tokens, the program's values are quoted" — which
smuggled in a language/program distinction that is not load-bearing and would have
foreclosed a program-level enum for no reason in the code. DT pushed back; retracted. The
coercer's enum arm, the scaffold's alias projection and 4005 all key on the AttrType, not
on where it was declared, so a program-declared vocabulary would ride the existing
machinery unchanged.

**Open — a program-level `enum`.** What it would add over a literal union: a NAME for a
closed set (today a union is repeated at every declaration; `schema` names records, not
unions), token spelling (`phase = loading` reading like `axis = y`), and the one thing
TypeScript never needed — a way for a PROGRAM to extend the `[ ]` layer's token
vocabulary, which today only the language can define. If built, the idiom split writes
itself: identifier-shaped program vocabulary (states, modes, phases) is an enum; values
that are someone else's strings (wire verbs, tags from data, anything with a hyphen or a
space) are a literal union. Not started; nothing in the current arc waits on it.

**Follow-on — the built-in closed sets declared as strings.** `method` and `format` are
closed sets declared `kind: "string"` with a TS union on the class, so `method = "PATCHE"`
passes every rung and fails at the fetch, while `credentials`/`tick`/`stretches` are
token vocabularies checked at compile. With authored-union AttrTypes now real, the string
ones can be declared as literal unions in the schema — compile-time membership, no
spelling change. Small; not done inside the review.

**RULED 2026-09-05 — B, the quoted member, everywhere; the bare token refused.** DT took the
recommendation. Built: the coercer's enum arm branches on `isAuthoredUnion` (a bare member
is refused with the quoted spelling named); 4005 gained a `quoted` branch so a bare token in
a `{ }` never recommends the slot form the ruling forbids; `method`/`format` became
`literalUnion(…)` in the schema — membership checked in slots AND bodies, spelled as they
always were (the corpus's eight `format = "text"` untouched). Pinned in dataschema (×2) and
diagnostics-hints. Fixture trap met on the way: `axis = { … x : y }` never yields 4005
because x/y are every View's attribute names and resolve as members — the token layer's
"the slot decides" property; the control uses fontWeight's semibold/regular instead.

(the ruling as it was posed:) **the spelling of an authored union's members at a use site.** Today both
`phase = idle` (bare token, the built-in vocabularies' spelling: "the language spells
closed sets as tokens, not strings") and `phase = "idle"` (the type was written with
quotes) are accepted. Two spellings for one thing is the kind of leak the language does
not otherwise allow; DT to rule which one is the language's, and the coercer refuses the
other.

One trap is measured and now documented there rather than warned about (DT: a warning is
"superfluous if the better path is described", and it would fire on legitimate code —
dynamic import is also used for lazy *initialization*): in a script, a **URL** specifier
stays external and truly defers, while a **bare** specifier is resolved from
`node_modules` and bundled whole (9.7 MB in a probe). Deferred in appearance only.

**Not a platform matter.** DESIGN-DIFF.md is the agent's own scope confession — it never
ported discover.fm's design system and left the app on the stock theme. Worth reading as
evidence of how an agent defaults, not as a Declare defect.

## The release process, regularized — **built 2026-09-05**

Prompted by v0.4.3: its notes were typed into `gh release create` from outside the tree,
the tag was made by hand, and one figure in them ("84.6 KB") was transcribed from a commit
message and was wrong at the tag (85.0, per `stats.json`) — the exact drift the derive
graph exists to prevent, on the one published artifact that was not a projection of
anything committed. DT: "regularized, so you're not going around the derive / push
process"; "formalized and documented."

**Ruled and built — a release is a projection of the tree.** Declared IN the tree, at the
arc's end (never at push time — a flag is not in history and not reviewable): a
`package.json` bump plus `releases/v<version>.md`, hand-authored notes whose H1 is the
headline ONLY (the tool composes `v<version> — <headline>`, so the version is authored in
one place) around `<!--stat:…-->` markers that `stamp-stats` fills — the number in the
notes is the number at the tag by construction. `release.mjs --scaffold <version>` bumps,
writes the skeleton, and PRINTS the commit subjects since the last tag (the checklist;
never written into the file — nothing machine-made lives there but stamps). `pre-push`
gains a third read-only question (a bump ⇒ its notes, committed; notes ⇒ a bump), in the
hook's refuse-never-write idiom, because a tag or commit made inside pre-push lands after
the pushed SHA. Publication is a consequence of the push landing: `release.mjs` (CI on
push to main, or `npm run release` by hand — it refuses if HEAD is not on origin/main) tags
HEAD, pushes the tag, and creates the GitHub Release or CORRECTS its body to equal the
file's projection — a hand edit on GitHub is overwritten, as an edit inside a stamp marker
would be. **The increment stays a judgment**: `--scaffold` refuses without an explicit
version; nothing infers patch-vs-minor. RELEASING.md rewritten around the flow;
`releases/v0.4.3.md` retrofitted so the first release under the scheme is the one that
prompted it. Pins in `test/release.test.mjs`; the docs test walks `releases/` for
fragments.

**Three invariants, and where each lives.** `releases/*.md` is a STAMP TARGET of
stamp-stats — hand-authored around markers, like README — never an OUTPUT of any rule (an
output is authored whole; the prose would be clobbered). A stamp in a release file is
FROZEN once its version is tagged (stamp-stats checks `git tag -l`): a release's figure is
a fact about its tag, and without the freeze every later derive would rewrite v0.4.3's
number and the published page would follow — the one deliberate impurity in a derive rule,
safe in both directions (the tag appearing changes no input hash, so not re-running is
what re-running would do; an input moving after the tag re-runs the rule, which declines
to write). And no duplicate document: the file is the source, the Releases page its
projection — the same inversion derive made for `declare-model.json`, extended to the last
published artifact outside it.

**Found by the dry run, fixed:** the stamper's marker key class was `[a-zA-Z.]+` — no
digits — so the new one-decimal key `calendar.wireKB1` never matched and was skipped
SILENTLY (a marker that never matches cannot reach the unknown-key error either). Now
pinned corpus-wide: every `<!--stat:…-->` in every stamp target must match the stamper's
regex AND have a FORMATS entry.

**Infrastructure note — the repo's first CI (DT, 2026-09-05: "let's go with that").** Before
this arc the repo had NO CI; the hooks' "CI is the net under it" comments described
something that did not exist. `.github/workflows/release.yml` (push to main →
`release.mjs`, `contents: write`) is that first workflow — considered, briefly set aside
for the manual command, then adopted. The by-hand `npm run release` remains complete
without it; the hook cannot publish (it may not write). Its first run corrects v0.4.3's
published body to the file's projection — the designed behavior, and the first proof
that the page follows the file.

## Text vertical centering — `y = center` back to the box, `TextLabel` for labels — **SHIPPED 2026-09-06** (ruled 2026-09-05)

Both the right fix for a real problem AND the correctness fix for what `Text` now supports.
Surfaced by the cadence eval: a large button's `+`/`−` looked mis-centered, which opened a
long design thread (DT + session). The finding underneath: **`y = center` on a `Text` does
not center the box — it optically centers the CAP BAND** (cap-top to baseline, via
`Text.alignBand`'s y-override, shipped 3cd39228 2026-07-17). That is typographically the
`text-box-trim: cap alphabetic` behavior CSS is only now adding — but it is the wrong
DEFAULT for three reasons DT named: (1) it is surprising and non-standard — every other
framework centers the box, and even CSS ships cap/ex trimming as opt-in, never the default;
(2) the cap band is wrong for the content `Text` now carries beyond words — a `+`, `−`, `·`,
`✕` sits on the math/x-height axis, not the cap band, so cap-centering floats it; (3) it is
a metric-based default that shifts on a font substitution. Measured: cap-vs-box centering is
`≈ (cap + descent − ascent)/2` — ~1px at UI sizes (invisible on the ~100 corpus decorative
sites) but growing to ~13px at display sizes, which is why the button drift is real and the
corpus churn is not.

**The build (small — it reuses machinery that already exists):**
1. Add `y = centerCap` (and hold `centerEx` until a mixed-case case asks) as position-vocabulary
   tokens — extend the `center | end` align enum (value.ts), route through the SAME `alignBand`
   path that cap-centers today. Non-Text / x-axis / no-ink → degrade to the box.
2. **Flip** `y = center` on `Text` to the geometric box — the ordinary meaning, matching every
   other view and CSS's default. Text stops overriding `alignBand` for `center`.
3. Library controls (~25 `y = center` label sites — button, menu, menubar, datagrid/table cells,
   checkbox, slider, …) opt into `y = centerCap` to hold their look. Hand-rolled app "controls"
   either opt in or migrate to `Button` (the [[project-discover-field-report]] SKILL-guidance
   cleanup). Decorative `Text` (~28 sites) just becomes box — ~1px, invisible.
   **Sequence: library opt-in FIRST, then the flip**, so nothing visibly regresses in between.

**Rejected on the way, deliberately:** a general `offsetX/offsetY` position primitive (an
anchor/registration point — pivot's position-twin). Elegant and it would have subsumed this
*and* the hero baseline case, but DT ruled it **not yet warranted** — a new public coordinate
concept for one contained need, with the layout-composition and reported-position questions
only half-settled. Ship a primitive when a 2nd/3rd customer knocks, not on spec. Also rejected:
a Text ATTRIBUTE for the centering mode (positioning is a placement concern, not a property of
the text) and CSS `text-box-trim`'s box-TRIMMING (it makes ink exceed the bounds — breaks
`clip`/footprint/hit).

**Left to app/library, NOT the language:** the cadence "hero" — mixed-size runs on one baseline,
wrapping as a sentence (`4 sessions · 3h 40m`). Many solutions (a custom baseline-flow layout, or
manual positioning off the exposed `Text.baseline`); none needs a language change, and the choice
is an app's. `HTML[]` was NOT the agent's instinct and is not a clean fix today: Declare's RichText
engine (rich-views.ts) packs a line at `line-top + halfLead` using the LEAD run's metrics, so it
top-aligns mixed sizes rather than per-run baseline-aligning them.

**How it shipped (2026-09-06), diverging from step 1's `centerCap` token:** the label case
became a **library class, `TextLabel extends Text`**, not a position-vocabulary token. Its whole
body is `y = { parent.height / 2 - this.baseline + this.capHeight / 2 }` — the SAME cap-centering
formula the old `alignBand` override baked in, now expressed in the open, reactive on the live
metric facts (`baseline`, `capHeight`), and pixel-identical to the retired default (a Button label
lands at y=12.80 either way). This beat a new enum token: no new surface in `value.ts`, it reads as
what it does, and it re-centers on a font swap for free. `Text.alignBand`'s y-override is GONE — a
raw `Text [ y = center ]` now box-centers like every other view. Library (12 sites) and Tracker (5)
converted to `TextLabel`; guide ch.5 + the centering pins updated. Symbols (`×`, `?`, `+`, `−`) that
were the metric-fragility argument now box-center correctly as raw `Text`.

**Filed, separate/bigger — RichText baseline + the line-box follow-on:** the RichText engine
(`rich-views.ts`) top-aligned every inline run (`t.y = py` from the LEAD run's metrics), so a run in
a different face — inline `code` (mono) most of all — rode ABOVE the body baseline. Fix (a),
shipped alongside this: each run now drops to the line baseline (`ry = py + bodyAscent - runAscent`;
a no-op for plain body prose). At today's content the correction is ~1px (same-size mixed-FONT), so
it is verified by hand (descenderless words: body and Courier-code ink-bottoms coincide at the same
row, vs a 1px split under the old top-align) plus the DOM↔canvas perceptual gate, not a committed
pixel pin — a 1px margin flakes on any font update.

**⚠ This is a STOPGAP, and the real design is owed as soon as variable inline size lands (feature b).**
DT's ruling: the block advance `adv` is BLOCK-derived, so every line in a block is a uniform height —
the reverse of CSS, where a line box is CONTENT-derived (max-ascent + max-descent across its runs)
and GROWS for a bigger run. Baseline-align on a uniform `adv` is only correct because no inline run
today exceeds the block size (code is smaller — it slides down into the existing box, nothing grows).
The moment per-span font-size ships (a run TALLER than the block), this methodology is inapplicable:
the line box must go per-line, content-derived by default (potentially VARIABLE line heights), with a
user-specified **`fixed line height of <X>`** optional attribute on RichText (**default OFF**) as the
opt-in override — the CSS `line-height` twin. Do this WITH feature (b), not before.

## L-32 — The Safari canvas-filter fallback ships in every build that draws · medium · open

**What.** A `draw()` paints into a canvas, even in a DOM build (each drawn view
rasterizes into its own). WebKit accepts `ctx.filter` and paints unfiltered, so a
drawing that sets a filter (`d.filter = "blur(2px)"`, or a style record carrying
one) is filtered by Declare itself in Safari: `canvas-filter.ts` with its blur and
color-matrix passes in WebAssembly (`filter-wasm.ts`, embedded as base64). It
does work only when a drawing applies a filter **and** the browser is Safari. CSS
filters on ordinary views never use it.

**Why it ships everywhere.** Since 2026-10-24 a build leaves a module out only on
a signal with no exceptions (`app-slimming.md` §1). A drawing's filter is a member
of its context, which code can reach by a name it builds and data can carry, so
no signal bounds it; and drawing ships in every build. The fallback costs 5.6 KB
gzipped (2.6 KB of JavaScript, 3.0 KB of base64 WebAssembly) on every page that
draws, which is nearly every app (the library's icons draw), for a case most
never meet.

**Options, none taken yet:**
- **Check whether current Safari still needs it.** If WebKit now honors
  `ctx.filter`, the fallback serves only older Safari, and whether to keep it is a
  support decision.
- **Load it on first use.** It stays in every build, so slimming decides nothing
  and production still equals development; it is fetched the first time a drawing
  sets a filter in Safari. The cost: that drawing's first frame paints unfiltered,
  then repaints. It relaxes §1's "nothing optional is loaded lazily".
- **Ship the WebAssembly as bytes, not base64,** in the same file: saves part of
  the 3.0 KB.

## L-33 — Two app ladder rungs fail since v0.5.3 · medium · fixed 2026-10-27

Found 2026-10-24 running `slim-corpus`, and reproduced on whole builds, at the
v0.5.3 release and at 0127ba80, so slimming is not the cause:

- **docs R5:** `expected app.location = "type/Motion", got "reference/Animator"`
  after a click on a reference row's type link (`app.detail.col.refCol.0.attrs.6.sig.ty`).
  **A runtime defect.** In selectable text a press keeps its native default, so
  the browser focused the link's `<a>`; `semantics-dom`'s `focusin` handed that
  to the focus service as a focus the program moved, which reveals — and it
  scrolled the link clear of the pinned bar between press and release, so the
  release landed on other content and the click was lost. A person pressing a
  link half under a pinned bar lost the click the same way. Fixed: a focus the
  browser gives while a pointer is down is a press's, and is not revealed
  (test/silent-failures). The script's wait for the host's smooth scroll is
  `drive.waitReal`, real time, as its comment always said.
- **homepage R6:** `phone-loop@390x844` differed from its baseline. **A stale
  baseline**: the route scrolls a heading to a fixed place, so the blueprint
  grid's phase there is the heading's place in the page mod 32, and the tracker
  card's figures line was shortened on 2026-10-22 (85a9291a), after the baseline
  — one wrapped line fewer above it. Re-blessed. Tracing it found a real fault
  in `GridBg`: near the end of the page its top was clamped to the content's
  extent, off the 32px lattice, so the last screenful's lines sat wherever the
  page's height left them (`phone-closer`). It now shortens instead of moving,
  and keeps its top on the lattice; `phone-closer` re-blessed for that.

## L-34 — A program whose script imports a module ships its bodies as text · low · open

`precompileBodies` (`tools/declarec.mjs`) reads a script block's names from its
`return { … }` binding, which an import-bundled block (ending
`return module.exports`) does not have, so the whole program ships its bodies as
text. Since 2026-10-24 a text body has the precompiled shape (the scope unpacked
once, `arguments` the body's own), so this costs speed, not correctness. Teach
it the bundled form.

## L-35 — A page that hosts islands carries every capability · low · open

A hosting page (tenants, the Inspector, `ship [ compiler ]`) keeps every
`hostsKeep` capability. When every tenant is compiled ahead (literal programs,
`ship [ islands ]`) the build knows each one's facts and could carry their union
instead; only a page that compiles at run time needs everything.

## L-36 — The slim corpus gate runs by hand · medium · open

`test/slim-corpus.test.mjs` (slim against whole, `--compare dev`, `--no-bridge`)
is the behavior check that slimming leaves out only what is unreachable. It takes
a browser and minutes, so it is outside `npm test`; the pre-push hook runs no
tests and the repository has no test CI. It has caught shipped defects (v0.5.3's
blank slimmed program with no theme). It belongs in whatever runs before a
release.

## L-37 — A subclass cannot change, add to or replace a child it inherits · low · design — optional, not planned

**What can't be expressed.** A class that extends another can set the base's attributes,
override its methods and add children of its own, but it cannot touch a child the base
declares: setting one of its attributes, adding a view inside it, removing it or swapping
it for a variant are all refused (redeclaring the name is DECLARE2000, which only fails at
instantiate, with a message that misreads the intent). It was first hit in August, when
`BarButton extends Button` tried to restyle Button's label `cap`
(`chrome-standardization.md` §3, left open there), and again in the theme design (December
2026): a design system can't change the base `Theme`'s `dark` State, so it adds a State of
its own that overrides it. The workaround in both cases is the one OpenLaszlo's users were
given: make what varies an attribute of the base that the child reads, or add a State.

**Why it's refused.** OPERA-4: a class's attributes are its public interface and its
internals stay its own, so a library can rename or rebuild a part without breaking the
classes that extend it. Named children are reachable by path in tests and the Inspector,
but that is the checking tools' access, not interface.

**Precedents.** Two families, with opposite track records:

| System | Mechanism | Track record |
|---|---|---|
| Godot (editable children), Unity (prefab variants) | Any inherited node's properties overridden by path | Overrides lost or out of sync when the base changes; the common advice is to expose values on the root instead |
| Figma | Nested instance overrides; later, "exposed" nested properties | Deep overrides reported unreliable after swaps; exposure is all-or-nothing |
| OpenLaszlo | None: parameterize the child through attributes, or restructure in `init` | — |
| Jsonnet | `child+: { … }` merges into a nested field | Works, but it is plain data with nothing private |
| QML | A base exposes a child with `property alias`; only aliases are reachable | Explicit; the base author decides |
| Web components | `part="label"` on an inner element; outsiders style `::part(label)`; wildcard forwarding is deliberately invalid | Well regarded |
| MUI | Named `slots` (replace a part) and `slotProps` (configure it), standardized across components | Being made universal |
| Kotlin, Swift | Members are final unless declared `open` | The model for opt-in |

Reaching any child by path breaks as bases evolve; named parts the base chooses to expose
hold up.

**A design, if it's ever wanted.** Opt-in per child, with two forms:

```declare-fragment
class Card extends View [
    open header: View [ height = 40, title: Text [ … ] ],   // part of Card's interface
    body: View [ … ]                                        // internal, as today
    ]

class NoteCard extends Card [
    header [ fill = #FFF4C2, Button [ label = "Pin" ] ],     // into an open child: its attributes, and children added
    ]

class PlainCard extends Card [
    header: SlimHeader [ ]                                  // replaced, allowed because SlimHeader extends View, header's class
    ]

note: Card [ header [ exists = false ] ]                     // removed: exists is an attribute; the same forms on an instance
```

- **`open`** marks a child as part of the class's interface, as Kotlin's `open` marks a
  member that may be overridden. Unmarked children stay internal, so nothing changes for
  existing classes.
- **A bracket on an inherited name** (`header [ … ]`, no colon and no class) works inside
  that child: the attributes set there are set on it, and views listed there are added to
  it (where its `defaultPlacement` says). Removing it is `exists = false`, an ordinary
  attribute. A constraint written there reads as if written inside the child.
- **Redeclaring an open child with a class** replaces it, only if the new class extends the
  child's declared class, so everything the base reads from it still exists. The compiler
  checks the class and every name.
- One form for subclasses and instances, as MUI's slots work for any caller. For themes:
  `open dark: State [ … ]` in `Theme`, and `dark [ colorSurface = #101418 ]` in a design
  system.

**Costs.** A keyword and a second meaning for a bracket after a name; library authors must
decide which children are interface; renaming an open child is a breaking change, like
renaming an attribute. **Status:** recorded as an option. Declare doesn't need it now:
attributes on the base and an extra State cover the cases met so far. Revisit if a third
real case appears.

