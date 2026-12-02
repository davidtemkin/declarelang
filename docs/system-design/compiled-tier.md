# The compiled tier — a Declare program's bodies as native code, JavaScriptCore as the fallback

**Status: CONCEPT, 2026-10-29. Nothing built; nothing decided. §6 is the plan for finding out
whether it is worth building.** This note records an assessment of compiling a Declare program
ahead of time to a native executable on Apple's toolchain, the one path out of several that
looks able to pay, and how it would be validated. It extends the kernel's design
([kernel.md](kernel.md)), whose Phases B and E it depends on. It changes nothing in the
language: every body keeps a JavaScript form that is always valid, and a compiled body that
answers differently from its JavaScript form is a bug.

---

## 1. The question

The Mac host runs a program in JavaScriptCore on a runtime thread; Swift applies its ops to Core
Animation on the main thread. JavaScriptCore is a mature JIT. Could a Declare program compiled to
native code do better — given that Declare is typed where JavaScript is not, but that a compiled
program which keeps JavaScript's semantics (dynamic property lookup, a tracing collector) would
only be competing with JavaScriptCore at its own game?

## 2. What a compile could reach — measured 2026-10-29

Twelve scenarios from the Mac A/B suite of the time (`mac-host/abbench.mjs`, since retired: the interactive benchmark, `tools/internal/benchmarks/interactive`, runs A/B comparisons now; planes off, one round, windows not
recorded), each host sampled for its whole life with `sample` at 1 ms. Thread CPU is the
measuring window's (the host's `stats`); the JavaScript share of the runtime thread is the
profile's (JavaScriptCore frames, jitted code, its GC and JIT threads), and includes load.
One round: indicative, not a benchmark.

| scenario | runtime thread ms | JS share of it | main thread ms | JS share of host CPU | WindowServer CPU |
|---|---|---|---|---|---|
| stargate-attract | 1600 | 90% | 81 | **86%** | 57% |
| boxes-motion | 998 | 85% | 349 | **64%** | 52% |
| tracker-scroll | 445 | 87% | 354 | 50% | 45% |
| tracker-search | 438 | 81% | 290 | 51% | 45% |
| desktop-window-drag | 125 | 71% | 74 | 46% | 49% |
| mm-era-flight | 3490 | 83% | 3796 | 43% | 58% |
| calendar-mode-zoom | 523 | 72% | 402 | 42% | 44% |
| sampler-grid-scroll | 769 | 78% | 1154 | 35% | 46% |
| twoway-hue | 131 | 56% | 194 | 26% | 45% |
| docs-font-zoom | 550 | 66% | 1932 | 20% | 46% |
| weather-filter | 259 | 44% | 557 | 16% | 46% |
| weather-sidebar-scroll | 73 | 70% | 2903 | **3%** | 47% |

What it says:

- **The main thread is about 95% native** (Core Animation apply, Core Text, AppKit), and
  **WindowServer** is another process at 45–58%. A compiled program touches neither. Its ceiling
  is the JavaScript share: about half of host CPU in the JavaScript-bound programs, almost
  nothing in weather or docs.
- **Little of the JavaScript time is the program's jitted code.** Most is JavaScriptCore's
  runtime paths — megamorphic property gets, array and `Map` slow paths, allocation, collection
  — and its JIT compiler threads. That is the cost of how the model is held in JavaScript
  objects: a class built per program class at run time (`instantiate.ts:722`), accessors by
  `defineProperty`, a closure per method per row, a `Proxy` on every tracked record
  (`data.ts:110`), and tracking that costs 2–4× the body it wraps
  (`mac-host/profile/REPORT.md`).
- **Without a JIT, every JavaScript number is 3.2–3.8× worse** (`REPORT.md` §7). JavaScriptCore
  in a third-party iOS app has no JIT.

The kernel is the evidence that the second point is where the lever is. With the JIT on, moving
numeric constraints into tables with static edges took desktop seed from 2.0 to 0.08 ms per
settle and weather resize from 9.7 to 3.5 ms per frame (kernel.md, *As built*). That came from
removing dynamic shape and tracking, not from native code beating a JIT.

## 3. Paths considered

| path | what it compiles | peak speed against JavaScriptCore | verdict |
|---|---|---|---|
| JavaScript → native (Porffor; Static Hermes untyped) | the same dynamic semantics, ahead of time | the same or worse: untyped Static Hermes ran *slower* than the Hermes interpreter on one microbenchmark (2388 vs 2086 ms), every value possibly a string or BigInt; Porffor runs "very limited JS" | no — startup and iOS only |
| typed JavaScript → native (Static Hermes, sound types) | typed code to native layouts, untyped to a fallback | large on typed numeric code (nbody 5511 → 565 ms; within noise of C on one benchmark) | real, but needs sound types Declare lacks; not a shipped toolchain |
| transpile to Swift | classes to Swift classes, records to `[String: Any]` | probably no better: many small reference objects with parent/child cycles mean ARC retain/release churn, and `Any` boxing for schemaless data | no — and a second 56K-line runtime to keep identical |
| **Declare → native through its own IR, JavaScriptCore as the fallback** | typed classes as fixed-layout tables, constraints as native functions with static edges, schema'd records as columns; the rest stays in JavaScriptCore | kernel-like (3–25×) on what it takes, nothing on the rest | **this note** |
| the same IR → WebAssembly | one artifact for browsers and the Mac | near-native for typed code (AssemblyScript 1.1–7× over JavaScript on numeric code) | a variant of the above: the kernel already ships as WebAssembly |

Prior art for the chosen path:

- **Qt's QML compilers** — the closest relative: a declarative UI language with JavaScript
  bindings. `qmltc` compiles QML types to C++ classes; `qmlsc` compiles bindings and functions
  to C++ and leaves what it cannot type as bytecode for the interpreter. Qt reports compiled
  bindings faster than its JIT in every category measured and about half the load time on
  low-end hardware. Its costs are instructive too: `qmltc` was still a technical preview years
  in, refusing documents with features it does not understand; `--static` slightly changes QML
  semantics; `qmlsc` has at times been commercial only.
- **Static TypeScript** (Microsoft MakeCode) compiles a sound subset of TypeScript to ARM Thumb,
  often comparable to V8 at a fraction of the memory — by refusing TypeScript's unsound parts.
- **Kotlin/Native** is the warning on collectors: years at 5–20× slower than the JVM on
  allocation-heavy code while its collector matured.

## 4. The design

### 4.1 Three tiers per body

Every constraint, method and handler is placed in the highest tier it can run in:

    EXPR    a numeric expression  → kernel bytecode                 (built: 35–55% of { } bodies)
    NATIVE  a typed body/method   → C → clang → machine code        (this note)
    BODY    anything else         → JavaScript in JavaScriptCore    (today's path; always valid)

The choice is per body and invisible to the program. Development builds, live edits, AppIsland
and programs compiled at run time keep every body in JavaScriptCore, as now.

### 4.2 The program image

As [kernel.md §2](kernel.md) designs it (Phase B): per class, a slot list with types (f64, bool,
string, view ref, record ref); per rule, its target, kind, phase and static read edges (the
compiler already closes 700/700 read sets in the corpus); templates for replicated subtrees
(Phase E).

### 4.3 A typed IR for bodies

The compiler already parses bodies as TypeScript. A lowering pass turns a body into a small
typed IR over f64, bool, immutable strings with UTF-16 semantics, view and record handles,
arrays of these, calls to other compiled methods, and a fixed set of built-ins (`Math`, string
comparison and concatenation, array `map`/`filter` with non-escaping lambdas). A body with an
`any`, a schemaless `:path`, an escaping closure, a call into `script`, or (at first) `Map` or
`Set` stays in JavaScriptCore whole.

### 4.4 Code generation

The IR is emitted as C. The kernel is C, so compiled bodies link beside it and read the slot
table directly; clang is the optimizer; the same source builds for every Apple platform, and
with clang's WebAssembly target for browsers if that variant is taken. Emitting LLVM IR
directly buys nothing over C to begin with.

### 4.5 Data

A schema'd dataset becomes kernel columns: a record is a row id, a field a column (f64, or a
string id), with a cell per (row, field) so a change still wakes its readers — the kernel's
`:field` data cells, generalized. That retires the `Proxy` for datasets with schemas.
Schemaless data stays as JavaScript objects, and the bodies that read it stay in JavaScriptCore.

### 4.6 Memory without a collector

Views live in the kernel's arena and come and go with their parent; rows belong to their
dataset; strings are interned and immutable; the native tier admits no escaping closure. So
nothing in it needs tracing, and whatever does is by definition in the JavaScript tier, under
JavaScriptCore's collector. This is a hypothesis about Declare's lifetimes being structural; §6
tests it before anything depends on it.

### 4.7 The seams

- Native code calls a JavaScript-tier body through the kernel's existing body callback.
- JavaScript reads native slots through the existing typed-array view of the table.
- Compiled methods are exported into JavaScriptCore as functions, so scripts and
  JavaScript-tier bodies call them as before.
- Text measurement is called directly from native code, without the bridge hop.
- Later, the Core Animation applier reads geometry straight from the table (kernel Phase D),
  and the op stream shrinks to text, style and structure.

### 4.8 Build

Compiled code exists only in a packaged app (`declarec`). On the Mac and iOS the program's code
is linked into the bundle: no `dlopen`, nothing for code signing or App Review to object to.

### 4.9 Exactness

Bit-identical with the JavaScript form, as the kernel's EXPR bodies are: f64 arithmetic as
JavaScript's; `Math` functions through the same libm JavaScriptCore calls on that platform;
number-to-string by ECMAScript's shortest round-trip rule; `|0` and `>>>` as int32 and uint32;
equality as `===` (`NaN` never equal, `-0` equal to `0`).

### 4.10 The language work it needs

None of it semantic; all of it in the type system:

- method parameters typed, by annotation or inferred from call sites (today they are `any`:
  `compiler/src/typecheck.ts`, `scaffold.ts`);
- `$data` and `:path` reads typed through schemas (today `any`);
- `as any` read as "this body stays in JavaScriptCore".

How much of this is needed is what §6 step 2 measures.

## 5. What it cannot change

The main thread's Core Animation apply, Core Text, and WindowServer. Programs bound by those
(weather, docs, scrolling generally) would stay roughly where they are.

## 6. Validation — each step gated, cheapest first

| # | step | answers | gate |
|---|---|---|---|
| 1 | **Addressable time.** Attribute runtime-thread JavaScript time per frame to bodies (which), tracking, replication, layout `place()`, springs, op building (`mac-backend`), collection — the runtime's `prof(1)` plus `sample`. | How much of a frame a compiled tier could own. | Stop if under ~25% of host CPU in the JavaScript-bound programs (tracker, calendar, desktop, marketmap, boxes). |
| 2 | **Coverage.** The IR lowering as a classifier only, over `apps/` and `library/`: per body, compilable or why not (`any`, schemaless data, closure, `script`, `Map` …), weighted by step 1's run counts. | What share of *hot* time compiles today, and which type fixes would raise it. | ≥50% of hot body time compilable now or after a short, named list of type fixes. |
| 3 | **Native vs VM vs JIT.** Emit C for today's EXPR bodies (their bytecode exists), link into a scratch host, A/B settle time against the kernel's interpreter and JavaScript bodies, with the JIT on and off (`JSC_useJIT=0` for iOS): calendar mode, desktop minimize, weather resize, marketmap slider. | Whether compiling the code pays, apart from the object model — or whether dispatch dominates small bodies. | Steers the design rather than stopping it. |
| 4 | **The object model — decisive.** Phase E for one case: the tracker's Issue dataset as kernel columns, `IssueRow` stamped from a template, bodies left in JavaScriptCore; settle traces bit-identical with today's. | Whether tables and templates deliver the large win (replication is about three quarters of a filter change). | ≥2× on the filter change; no regression anywhere in the suite. |
| 5 | **Native bodies.** The IR and C emission for §4.3's slice, applied to stargate (86% JavaScript), calendar (drag handlers, springs) and desktop window drag. | The gain from compiling methods and handlers on top of step 4. | A clear gain over step 4 alone, JIT on and off. |
| 6 | **End to end.** The usual A/B, back to back, alternating order, median of paired changes: host CPU, WindowServer, frames, time to screen, startup, memory, app size; the Mac with and without the JIT, iOS if in scope. | The answer in the terms planes are judged by. | Wins in the JavaScript-bound programs; no regression elsewhere. |

Correctness throughout is the kernel's discipline extended: settle traces (a scripted stimulus,
every slot after every settle) compared between the JavaScriptCore and native tiers;
bit-identical tests in the manner of `test/kernel-expr.test.mjs`; the three-host conformance
oracle as it stands.

Steps 1 and 2 change neither the runtime nor the compiler's output, and would say in about a
week whether the rest is worth doing. Step 3 can run beside them.

## 7. The expected outcome, stated so it can be checked

Steps 3 and 4 will probably show that most of the gain is the **object model** — tables,
static edges, templates, no `Proxy` — rather than native code, as with the kernel. If so, kernel
Phases B and E alone, bodies left in JavaScriptCore, capture most of this on the Mac at a
fraction of the cost, and native bodies earn their keep where there is no JIT: iOS.

## Sources

- Static Hermes: [React Native EU 2023 announcement](https://speakerdeck.com/tmikov2023/static-hermes-react-native-eu-2023-announcement),
  [How to speed up a micro-benchmark 300x](https://tmikov.blogspot.com/2023/09/how-to-speed-up-micro-benchmark-300x.html)
- Qt: [The numbers — the new Qt Quick Compiler](https://www.qt.io/blog/the-numbers-performance-benefits-of-the-new-qt-quick-compiler),
  [QtQuickCompiler on low-end embedded Linux](https://www.qt.io/blog/benchmark-of-qtquickcompiler-on-low-end-embedded-linux),
  [qmltc](https://doc.qt.io/qt-6.3/qtqml-tool-qmltc.html),
  [Qt Quick Compiler](https://doc.qt.io/qt-6.9/qtqml-qtquick-compiler-tech.html)
- [Porffor](https://github.com/CanadaHonk/porffor)
- Static TypeScript: [paper](https://mmoskal.github.io/pdf/static-typescript.pdf),
  [Microsoft Research blog](https://www.microsoft.com/en-us/research/blog/rocket-fast-embedded-typescript-for-makecode-arcade/)
- [AssemblyScript on numeric benchmarks (Iowa State)](https://lib.dr.iastate.edu/creativecomponents/558/)
- [Kotlin/Native against the JVM](https://discuss.kotlinlang.org/t/why-is-kotlin-native-much-slower-than-jvm/10226?page=2)
- Swift ARC: [retain/release in a linked list](https://forums.swift.org/t/improving-linked-list-performance-swift-release-and-swift-retain-overhead/17205),
  [ARC and GC](https://forums.swift.org/t/swift-arc-and-memory-footprint-vs-jvm-and-gc/73151?page=2)
- JavaScriptCore without a JIT on iOS: [Lucid](https://lucid.co/techblog/2019/01/03/javascriptcore-10-months-later),
  [Skip](https://skip.tools/docs/modules/skip-script)
