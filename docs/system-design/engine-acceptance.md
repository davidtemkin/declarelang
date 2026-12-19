# The engine's acceptance bar

What has to hold, on one build, before a change to the engine — the kernel, the settle, rows
sharing a rule, views waiting to be built, the compiler's checks of formulas — is released.
Agreed 2026-12-18 (DT), after rounds of fixes that each turned up the next: a fixed bar, met once,
then the engine frozen for that release.

## The bar

1. **The suite.** `node tools/internal/run-tests.mjs --full`, the ladder
   (`test/ladder.test.mjs`, `test/eval-references.test.mjs --ladder`) and `npm run test:derived`,
   all passing. A file that fails only under the suite's load is run alone and under CPU load, and
   recorded either way.
2. **The shortcuts answer as the plain path does.** `test/shortcuts-differential.test.mjs`: every
   app, and with `ALL=1` every program in the corpus, run with every shortcut on and with every
   shortcut off (`DECLARE_SLOW=all`: `wait`, `lazy`, `recipe`, `plan`), as the page runs (`DECLARE_HEADLESS=page`), on a clock the
   runner turns, each control pressed — every attribute of every view the same.
3. **Rows show their own answers.** Every row binds its own rules (engine-architecture.md): there is
   no shared rule to audit. What is checked instead is that a value an instance takes from its
   template is read and woken per instance (`test/template-values.test.mjs`), and — before a
   release that touches the engine — that every app, started and pressed through, ends in the state
   the last release's build gives (the cross-tree run described in engine-architecture.md §6).
4. **The settle never runs a rule on half-moved inputs.** The random-graph fuzzers
   (`declare-cache/tmp/agent/adversary2/glitch*.mjs`, to be kept in `test/` as tools) at zero
   glitch runs and zero wrong finals, on both kernels; `test/kernel-conformance.test.mjs` with the
   two kernels agreeing on every case.
5. **Programs from the field.** The Cognitive Tours viewer's checks and the Bram Studio workspace's
   open (judell/cognitive-tours, judell/bram-studio; issue #47), in Chrome: shapes the corpus does
   not have — lists from derived datasets, rows within rows, overlays over them.
6. **The adversarial set.** The round-2 programs (row-sharing generators, batteries, minimal
   repros: about 950) each pass, or are listed below as accepted with the reason.
7. **Performance held.** jfb in Chrome against the last release, both orders in one session; rule
   runs per app (boot and every control pressed) against the last release. A regression is named
   and accepted by DT, or fixed.

What the bar does not cover — Safari, the Mac host, WebGPU — is run before a release as their own
checks, and said in the release notes when not run.

## Freezing

Once the bar holds, the engine takes bug fixes only until that release is out: no new shortcut, no
optimization, no change to how the settle orders or how rows share. A fix is checked against the
bar's items that touch it, and the whole bar runs again before the release.

## The shortcuts, and what makes each one safe

- **Rows sharing a rule: removed (2026-12-18).** Every row binds its own rules, as every other view
  does. Sharing was the one mechanism in the engine where a value reached a view by copy, and it
  could not be made sound by fixing what was found: it depended on knowing everything a rule's answer
  hangs on, every way one row's value becomes its own, and a leader row's whole life, and each review
  found more of each (the first review on 12-18 found ten programs, the first a plain list). Its cost
  was measured (jfb: creating 1,000 rows 109 → 144 ms, 10,000 rows 790 → 1,590 ms) and recovered
  without it — by removing work no row needed — in engine-architecture.md, which also records why a
  rule bound once on the template was measured and not built. `engine/plans.ts` is deleted.
- **Where an attribute is read from, worked out once per template** (`values.ts planOf`): a function
  of the template and its class as lowered, which do not change. `DECLARE_SLOW=plan` works it out at
  every read, for the differential.
- **A view waits to be built** (`buildWhenShown`) only where a class asks for it; that is a
  documented meaning of the language, not a hidden shortcut.
- **Templates lowered on first use, DOM recipes cloned**: caches of deterministic steps.

## Accepted, open

| Finding | What | Why accepted for now |
|---|---|---|
| G15 | In a formula, a record held by an `object`-typed attribute is not `===` the same record read as `:@` (`indexOf`, `includes` likewise): the attribute gives the raw record, `:@` its tracked view. | Fixing it means one identity for a record in every context — a formula and a method it calls see different forms now, and library code compares across them (two attempts, 12-18, each broke the accessibility composites). Workaround: give the attribute a schema type (`sel: Item? = null`), whose reads are the tracked view. |
| G4 | False refusals: `new Map().set()` in a formula; a conditional pair refused as a cycle that never loops. | A program refused, never a wrong value; the effects check errs toward refusing. |
| G8 | A State whose condition reads its own override fails boot with a change-handler message instead of naming the cycle. | A message, not a wrong value. |
| G12, rest | An App's `onInit` reads a size no settle has given yet; a local named `parent` is accepted. | Low; the first is how `onInit` is documented to run. |
| G16 | A spurious "handler read x" warning after `createView` and a `rotation` write. | A warning, not a wrong value. |
| A cycle's aftermath | After a reported constraint cycle the rules still queued are dropped (running them would repeat the loop), so they hold old values until one of their inputs moves again. | By design for a real cycle; it matters when a cycle is reported falsely, and the three false reports found on 12-18 are fixed. Requeueing after a cycle is a design question. |
| Slow convergence | A centered, content-sized stack with a wrapped `width = 100%` Text halves toward its answer and passes the 100-run limit when its widest child shrinks (review 2, finding 6). | Older than the engine's changes; a layout question (the stack and the wrapped text should meet in two passes), not the settle's. |
| `this.children` | Compiles in a formula though View has no such member, and is never updated (`childViews` is the member). | A compiler check to add: an undeclared member read in a formula. |
| Decorators | A decorator in a `script` compiles clean, then fails at boot (V8 has none). | Not supported (DT 2026-12-03); a compile error refusing them awaits DT's ruling. |
