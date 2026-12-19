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
   shortcut off (`DECLARE_SLOW=all`), as the page runs (`DECLARE_HEADLESS=page`), on a clock the
   runner turns, each control pressed — every attribute of every view the same.
3. **Rows show their own answers.** `test/row-sharing-audit.test.mjs` over the corpus: at the close
   of every settle each shared rule is worked out again for every row that follows it; nothing
   differs.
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

- **Rows sharing a rule: off (2026-12-18).** Every row binds its own rules, as every other view
  does. Sharing was the one mechanism in the engine where a value reached a view by copy, and it
  could not be made sound by fixing what was found: it depends on knowing everything a rule's answer
  hangs on (more than the cells it reads: its view as a value, an object it makes, a closure, a script
  call, a clock), every way one row's value becomes its own (a write, a Spring, an Animator, an image
  landing, a layout), and a leader row's whole life (removed, handed on, led afresh, recycled). Each
  review found more of each — an independent review on 12-18 found ten programs, the first a plain
  list — and the copy itself disturbed the dependency graph (issue #47: a list's rule subscribed to
  its rows' heights). The cost, on jfb: creating 1,000 rows about 109 → 144 ms, 10,000 rows about
  790 → 1,590 ms. The code stays in `engine/plans.ts` behind the development switch
  `DECLARE_SHARE=on`, to measure what replaces it: a rule the compiler proves is the same for every
  row, held once on the template in the cell that already serves a template's constants — no leader,
  no copy. That is a design of its own, not a fix.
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
