# Running & hosting

Declare turns source into a running app **three ways** — the dev server compiles on
request, `declarec` precompiles ahead of time, and the browser compiles in-page. All
three share **one compiler** (the parser/checker/schema in `runtime/`) and **one flag
model** (`compiler/src/flags.ts`, §Compile flags); only the surface differs.

## The three models

Every deployment is one of three arrangements, and the same page boot
(`browser/boot-page.js` → `host-client.js`) runs the program in all of them — the
URL and history mirror, islands, the title. What differs is what is on the page
beside it, and where a program comes from. The page itself is written by one shell
(`browser/serve-core.js`) for all three.

What may differ between a development page and a production build is listed in
`tools/internal/dev-build.mjs`: the build flags, each line of the runtime that asks
whether it is in production, and the steps only a build takes. Anything not listed is
the same in both, and `test/dev-build.test.mjs` fails on a difference the list does not
have. `test/dev-build-walk.mjs --record` uses every app as both, side by side; the test
asks for it when a file that decides a difference has changed.

| | **1 — Production package** (`declarec`) | **2 — Developer** (dev server) | **2A — Developer, static host** |
|---|---|---|---|
| What is deployed | One folder per app: `index.html`, `app.<hash>.js`, data, its islands' artifacts | The repo, served by `npm start` | The repo, served as files (GitHub Pages) |
| Runtime on the page | One file: run path + kernel + page host + program; slimmed to this app and its tenants; one backend | The uniform boot (`bundles/declare-boot.js`): full registry, both backends, page host, compiler loader, Inspector, live edit, SW registration, launcher | The same uniform boot, one file, cached across every page |
| Where the program comes from | Inlined in `app.<hash>.js` | Compiled from source per request, server-side (`POST /compile`) | The artifact (`bundles/cache/<key>.json`) when one matches `(program, render)`; else compiled in-browser |
| Body functions | Emitted at build time | `new Function` at boot | `new Function` at boot |
| Compiler on the page | Only when the program declares it (`ship [ compiler = true ]`), with the library beside it | On the server, always fresh | Lazy — first live edit, or first program with no artifact |
| Parser / checker in the boot | None | None | None |
| Sources on the host | Only what `ship [ files = […] ]` names, copied in with its reader segments | All | All |
| `AppIsland` tenants | Artifacts built ahead (a literal `program`, or `ship [ islands ]`), each with what it would carry alone, transitively; loaded on demand; unbuilt → a reported error | Compiled from source on demand | Artifact if prewarmed; else lazy compile |
| Live edit / editable demos | Only with `ship [ compiler = true ]` | Present | Present |
| Inspector, `?render=canvas`, browse-to-run | The Inspector with `ship [ inspector = true ]`, compiled ahead; the rest absent | Present | Present (the service worker makes browse-to-run work) |
| Service worker | None | None (the server's marker evicts one) | Registered by the boot: run pages, cache-busting |
| Freshness | The build | The source on disk | `derive` + prewarm artifacts, closure-validated |
| Error prose | Codes (`declare-help` decodes); sentences with `ship [ inspector = true ]` | Full sentences | Full sentences |
| The reported number | **This one**, measured on the package | — | — |

**What a package carries is declared, never inferred.** A package is a folder that needs
nothing outside itself, and the build reads two things to fill it: the source, for what a
literal names (components, data beside the program, island programs), and the program's
`ship [ … ]` block for what no literal can say — islands mounted by computed name, files
read from elsewhere, whether it compiles at run time, whether it answers questions about
itself in production (`runtime/src/parser.ts Ship`; the reference page *ship*). The block
folds across includes, so a component states its own needs. The build never guesses: an
island whose program it did not compile is a reported error at mount, and there is no scan
for "this looks like it edits source". The other two arrangements carry every source and a
compiler, and read none of it.

**No host ever parses.** Every compile — the dev server's, the in-browser worker's,
the build's — yields the *program object* (`compiler/src/program-build.ts`): parsed,
checked, its dependencies applied, stamped trusted. The runtime instantiates it. So
the boot bundle carries neither the parser nor the checker (the web host imports the
runtime through `runtime/host-api.js`, and the build substitutes `check.js` with the
same stand-in a production package ships — `test/boot-bundle.test.mjs` holds the line
from the boot's own build options). The one host that reads Declare at run time — the
Inspector's evaluate strip — takes the parser and the checker from the compiler bundle
it loads to compile itself (`provideEvalParser`, `provideChecker`).

## Dynamic (dev server)

`npm start` runs `server/index.mjs`. It serves the tree and compiles each example's
`.declare` on request — the program URL is the address (`…/<name>.declare`), with
`?render=canvas` for the Canvas backend. Compile-on-request means an edit + reload shows
immediately. That is the server's entire job — no chat, no persistent connection, no
data API.

**Where the compile runs is the one place the two hosts diverge, on purpose.** A run
navigation resolves through one of the two boot requests below (load a build / resolve a source); what
differs between hosts is only the *compile* tier. Under the dev server, boot detects the
server (`window.__declareServer`, stamped on every page) and compiles on the server via
`POST /compile`: the browser sends the source and gets the finished program back,
downloading no compiler and preloading no component library — the Node compiler has both
and resolves only what the program uses, demand-driven
(`compiler/src/include-node.ts`). On a static host there is no server, so that same tier
compiles **in the browser** instead — since 2026-08-13 just as demand-driven, over the same
search path (below), so the two differ in *transport* (fetch vs filesystem) and no longer in
what they resolve or when. Same request surface, same run shell — only the
location of the compile changes, which is why a large app with no prewarm still loads light
in dev. `browser/boot-uniform.js` branches on the flag.

The server also builds the standalone **build** artifact on demand and serves it at
`/build/<name>/` (a `?build` request redirects there): the same `declarec` output
(below), built once and cached on disk. `ensureProdBuild` keys the cache by a hash of
the source + toolchain fingerprint, partitioned per render backend (`.prod-cache`,
`.prod-cache-canvas`), so a repeat request is a straight cache hit. The `?render=canvas`
modifier selects the backend (the old `/prod-canvas` address is gone — canvas is a
modifier now, not a second path). And `POST /compile` is the live delegate the
playground/editors hit — source in, app JS out, typechecked like every other compile.

## Production build (declarec)

`tools/declarec.mjs` is the ahead-of-time build — the analogue of `lzc`. It
precompiles the app once (`compiler/dist/declarec.js`: parse + resolve + typecheck →
a serializable program), embeds it as a JSON string (parsed at boot; far faster than
re-parsing source, and position-stripped by default), and bundles the runtime's
**run-path only** with esbuild — the parser and typechecker are tree-shaken out. The
output is a self-contained `dist/` (an `index.html`, a content-hashed `app.<hash>.js`,
copied data assets) deployable to any dumb static host. `buildProduction()` is
exported so the dev server produces (and caches) the identical artifact on demand.

**Registry slimming** rides on this build: only the component classes the app can
instantiate are bundled; the rest — most importantly the whole rich-text engine
(`rich-text.ts` and its readers and layout paths) — are dropped. See §Slimming.

## Static hosting (GitHub Pages)

The whole tree is served from a dumb static host (GitHub Pages, `.nojekyll`) with no
Node and no compiler on the critical path. Every path is relative, so it is
subpath-portable — a project page under `/<repo>/` resolves everything the same.

**The launcher URL** (`index.html?apps/calendar`) is the *universal* cold-start entry: a
bare-path query on the entry page names a target program; the page installs the service
worker FIRST, then navigates, so the `.declare` (or directory-program) URL arrives with
the SW in control and becomes a run page — where a cold direct link would have served
raw source. Under the dev server the same URL redirects immediately (the server marker
suppresses the SW and the server answers the target itself), so one URL form works on
both hosts. Grammar and the same-origin/no-escape guards: `boot-uniform.js
launchTarget()`; gated on the entry page's `launcher: true` so run pages never
reinterpret their own query params. A query that reads as flags (`?render=canvas`) is
never a launch; the target's own query and fragment ride through
(`index.html?apps/docs/docs.declare#guide/04-tree`). For the distro's own `apps/`,
the plainer **directory URL** also cold-starts directly — the committed stub below —
so the launcher form is needed only for programs without one (a bare `.declare` deep
link, `my-apps/`, a mounted project).

### Cold directory URLs — the committed stub

`…/apps/<name>/` — the directory-program form — is the address you publish, and it
works on a **cold** static host: every program directory under `apps/`, at any depth
(`apps/games/tempest/` as much as `apps/calendar/`; `tools/internal/program-dirs.mjs`),
carries a generated `index.html` (`tools/internal/bake-app-stubs.mjs`) whose relative
paths to the platform are counted from its own depth, built from the same
shell as the run page both hosts serve (`browser/serve-core.js` — `stubPage()` and
`runWrapper()` share one template, parameterized only by the script block). It
differs from the run page exactly where coldness demands it: `main` is computed **at
runtime** by the shared `directoryProgram` rule, so one baked file survives any
deploy prefix and both slash forms; and a request *modifier* (`?viewer`, `?extract` —
unanswerable without a worker) boots the RUN view and reloads once the SW is ready,
which then serves the requested mode.

Each stub serves **exactly one navigation per visitor** — the cold one. The dev
server shadows the file entirely (its directory-program rule answers before any
static serving), and the installed SW intercepts the same URL thereafter; a static
host that serves a directory's `index.html` (GitHub Pages, Firebase, S3, nginx) needs
no rewrites, no `404.html`, no configuration. Lifecycle is the standard
committed-artifact one: the pre-commit hook bakes the stubs *before*
`stamp-version.mjs` stamps their `?v=` cache-buster and folds their normalized bytes
into the `BUILD_ID` (a stub-template change busts deployed caches like any platform
change); `test/serve-parity.test.mjs` locks shell identity with the run page and
regenerates each committed stub from the live template, failing on drift. v1 bakes no
crawler content into stubs — the root page remains the one curated SEO surface
(`bake-homepage-crawler.mjs`); the `staticBlock` seam stays open.

The model is **two requests, not one ladder** (`browser/boot-uniform.js`). Loading a
build and resolving a source are different questions, and boot knows which it is
asking *before* it asks anything:

0. **Load a build.** A curated set ships precompiled under `bundles/cache/` — the
   parsed, checked program as an object (`programJson`), which the runtime
   instantiates with no parse — the one an island's program arrives in too.
   `browser/prewarm-manifest.js` — the one declared list, compiled into the boot
   bundle — says whether this program is one of them, so the answer costs no request.
   If it is, the artifact is fetched and rendered: no compiler, no compile, **and no
   validation round trips**. The cold pages a static host serves — the committed
   stubs, the root page — `preload` the artifact (and the demo seeds) in their head,
   so that fetch leaves with the HTML rather than after the boot bundle has arrived
   and run: one round trip off the cold first frame (measured on GitHub Pages: the
   artifact took ~115 ms after the bundle; preloaded, it is already there). Trust here is the deployment's assertion, kept true by
   `derive` and by pre-push refusing a stale or uncommitted derive — not
   re-established by every reader on every load. Skipped entirely on the dev server,
   where the source on disk is the truth.
1. **Resolve a source — fast path.** The compiled program is cached, keyed by the
   platform `BUILD_ID` + the app's identity, and reused when its **dependency
   closure** still checks out (`closure.js isUpToDate()`) — render at once, no
   compiler, no compile. ~130 ms to a painted app on a real CDN. On a static host
   that cache is CacheStorage and the closure is probed over HTTP; on the dev server
   the cache and the check both live on the SERVER, where the closure is answered
   from disk and a reload costs one request.
2. **Resolve a source — slow path** (first visit, or the source moved): compile —
   **the full compile, typecheck included, identical to every other surface** —
   render, and store the result with its closure. In the browser this runs in a
   module **worker** (`browser/compile-worker.js` behind
   `browser/compiler-client.js`), off the main thread, byte-identical by construction;
   on the dev server it runs in the toolchain realm.
3. **Live edits** ("Edit this page", the demo previews) ride the same compiler
   client, warm-loaded in the background off the paint path. An edit is neither of
   the two requests: it is "compile this buffer I am holding" — no URL to resolve, no
   closure to check, nothing to cache.

**`?clear`** on an entry page drops every cache on both sides for the one case none
of the above covers — an *incomplete* closure. See
[requests.md](declare-docs:system-design:requests).

Until 2026-08-12 this was one speculative ladder — prewarm → cache → compile — in
which the build tier was tried blind (a 404 on every load of every program not on the
curated list) and then, because a speculative tier cannot be trusted to short-circuit,
re-fetched **every** entry of its stored closure in full before daring to use what it
already held. Measured on `apps/tracker`: 1 request for the artifact, then 18 more
totalling 230 KB, 15 of them library sources shared with every other app, all
discarded after hashing.

### The platform bundles — one path, freshness by construction

The page loads the platform as **one file**: `bundles/declare-boot.js`
(~58 KB gz, `tools/internal/build-boot.mjs`) — the whole boot graph (web client +
compiler client + the runtime run-path, ~50 modules) bundled, so a load makes one
platform request instead of fifty. The in-browser compiler
(`bundles/declare-compiler.js`, ~1 MB gz, `tools/internal/build-compiler.mjs` — the
Declare core + TypeScript + the embedded `lib.d.ts` closure) stays a separate,
**lazily** fetched artifact — slow path and live edits only.

Every `index.html` imports the boot bundle — dev and deploy, **one path, no
mode**. What makes that viable is that bundle staleness is structurally
impossible rather than remembered about (`tools/internal/bundle-freshness.mjs`, one rule:
any input newer than the artifact → rebuild):

- **at commit** — the pre-commit hook (`tools/internal/hooks/pre-commit` →
  `stamp-version.mjs`) rebuilds any stale bundle *before* hashing the
  `BUILD_ID`, then stages it: a commit cannot ship a bundle older than its
  inputs;
- **in dev** — the dev server rebuilds a stale bundle **on demand** when the
  artifact is requested, so an edit to the runtime or web client is live on the
  next refresh with no manual step.

Those two are the only serving paths — the dev server locally, the committed
tree deployed — so there is no manual rebuild case at all.

The unbundled `browser/*.js` + `runtime/dist/*.js` modules remain in the tree (the
bundles are a *transport*, not a fork): tests, the dev server's own pages, and
tooling import them directly.

Nothing in the platform is ever *probed* for freshness at load: the runtime,
the bundles, and the library are fixed at platform build time and gated
wholesale by `BUILD_ID` (the OL5 LFC model) — an app's closure records **its own
sources only**.

`compile()` is parameterized by an `IncludeHost`, and the seam is **async** —
`resolve` may answer with a value or a promise. Node reads the filesystem;
`compiler/compile-browser.ts` injects a **fetch host** that reads each file over
HTTP as the include walk reaches it. Both go through the one ordered search path
(`include-search.ts`: the including file's own directory, then the library root),
tried strictly in sequence, because *first hit wins* is an ordering guarantee a
parallel probe would quietly break.

Until 2026-08-13 the seam was synchronous, which a browser cannot satisfy: every
file had to be **in hand before the compile started**. That cost two things, both
now deleted. The page downloaded the entire component library up front — ~28
sources, on every load, whether or not anything compiled — and an app's own
`include`s could not be known in advance at all, so the client **regexed the
source** for `include [ … ]` and prefetched what it found: a second, cruder
include discovery running ahead of the real parser, seeing only literal quoted
paths. Now only the small tag→file **manifest** loads up front (the auto-include
pass needs the table to know which components a program names) and its values are
fetched only when a program actually reaches them. Measured on `lzx-dashboard`,
a static-hosted app with three of its own source files: 104 requests → 76, of
which library sources went 28 → 2. On a **prewarmed** page, which compiles
nothing, 49 → 21 with no library sources at all.

Library sources are cached for the life of the page — they are immutable within a
`BUILD_ID` bucket, so a change to one bumps the id and drops the whole cache
bucket. App sources are re-read every compile, exactly as the Node host re-reads
them from disk.

A library component's SOURCE is still a closure entry, though: its text shapes
the compiled output exactly like an `include`, so editing one invalidates an
app's cached compile and forces a recompile — verified in a real browser, along
with the control that an *unchanged* reload does not recompile. (Only the
runtime/compiler **bundle** stays out of closures, gated by `BUILD_ID`.)

**One key space.** Closure ids are DEPLOY-RELATIVE from both producers — a
browser compile and `tools/internal/prewarm.mjs` — so `boot-uniform.js
closureUrl()` resolves every id with one rule against the distro root. Until
2026-08-13 the browser keyed an app's own includes relative to the *program* and
only library ids to the distro, which cost a prefix special case in the probe and
silently swallowed a leading `..`: `include [ "../shared/x.declare" ]` resolved
on Node and missed in the browser. The browser walk now starts in the program's
deploy-relative directory, so canonicals come out deploy-relative and the two
hosts name the same file. A cross-host test pins it.

### Browse-to-run (service worker)

**The program URL is the app's canonical address** — the OpenLaszlo model
(`…/calendar.lzx?lzt=…`), identical on the dev server and on a static host once
the service worker is installed:

| request on `…/app.declare` | you get |
|---|---|
| a top-level **navigation** (no params) | the RUNNING app, in a generated wrapper |
| `?viewer=reader` / `?viewer=source` / `?viewer=edit` | the **viewer** app on that tab (literate reader / verbatim source / live edit) |
| `?segments` | the reader's highlight data as JSON |
| `?extract` | the **static extraction** document — content as semantic HTML (`text/html`) |
| `?file` | the EXACT source file (the bytes, `text/plain`) |
| `?render=canvas`, `?crawler=true` | the same orthogonal modifiers as everywhere |
| a **fetch** of the same URL (an include, the viewer, `curl`) | the source bytes (`text/plain`) |

The navigate/fetch discrimination is the service worker's own (a top-level
navigation vs a subresource request); the dev server applies the identical rule
(`Sec-Fetch-Mode`), so a person and a program each get the representation they
mean at one URL. Both hosts serve the SAME run shell — a tiny page booting the
platform bundle with `main` = the program's own URL (the page's address IS the
`.declare`, so the program's relative resources resolve against its directory
for free). From there boot walks three tiers to get a program:

1. **Prewarm** — a committed precompiled artifact (`bundles/cache/`), validated against
   the live source by re-probing its dependency closure (content hashes of the main file
   and every `include`). Deployment-independent: it works the same on the dev server and a
   static host, and when it hits, the program renders with no compiler and no compile. It
   is a *validated cache, not a production build* — editing the program or any included
   file changes a hash, fails the check, and falls through. (This is why prewarm can never
   serve a stale program, and why the run page must boot from the deploy root so its
   `relMain` matches the committed key.)
2. **Cache** — a previous in-browser compile in CacheStorage, re-validated by its closure.
   Static-host only; the dev server recompiles instead, to stay honest with the file on disk.
3. **Compile** — the fallback, and the only tier that differs by host: on the dev server it
   is `POST /compile` (server-side, no compiler shipped, library resolved demand-driven); on
   a static host it is the in-browser compiler (fetched once, cached by `BUILD_ID`).

The once-irreducible gap — the very first visit to a bare static host, before the SW
exists — is closed for directory URLs by the committed stub (§Cold directory URLs
above), which is why the directory URL is the address you publish. A cold *file* URL
(`…/name.declare` with no worker) still serves what a dumb host can: the bytes.

Cache-busting is content-hash driven (`BUILD_ID`, `tools/internal/stamp-version.mjs`).
Because nothing is bundled ahead of time on this path, the `build` request doesn't
apply here — this path only *runs* — while the `render` modifier does, and typecheck
is always on.

## Compile flags

`runtime/src/flags.ts` is the single registry, `FLAG_SPECS` — exactly **four modifiers**,
`render` (dom/canvas/gpu; gpu experimental), `crawler`, `kernel` (wasm/js, for a build) and `accessibility` — with `DEFAULT_FLAGS`.
Three readers derive from it: the program parser's `defaultFlags [ … ]`, and in
`compiler/src/flags.ts` `parseFlags(URLSearchParams-like)` for the server and browser URL
queries and `parseArgvFlags(argv)` for the CLI. Every modifier is written `name=value`, with
the same names and the same values on all three: `render = canvas`, `?render=canvas`,
`--render=canvas`. A boolean's values are the words `true` and `false`. There are no
aliases.

The former knobs `slim`, `stripPos`, `prod`, and `typecheck` are **not** modifiers
(docs/system-design/requests.md §"Removed knobs"): a `build` always slims and strips positions (the
escape hatch is `declarec --debug`, which keeps the full registry and source positions);
`prod` became the `build` request (§Request types); and typecheck is a mandatory phase
of every compile — always on, with no flag or option. The compiler's internal options
still carry `stripPos` (the `build` act sets it); only the externally-named FLAG surface
is the four modifiers.

## Request types

Orthogonal to *how* a source compiles (the modifiers above) is *what* a URL returns
for it — the **request type** (`compiler/src/reqtypes.ts`), modeled on OpenLaszlo's
`lzt`, exactly one per URL. `requestType(URLSearchParams-like)` reads them: `run` (the
app, the default, no param); `build` (`?build` → the standalone deployable, served at a
directory address); the three viewer tabs `?viewer=reader` / `?viewer=source` / `?viewer=edit`
(the literate reader; the verbatim source shown *in* the viewer; the live-edit
workbench); `file` (`?file` → the exact source bytes, `text/plain`); `segments`
(`?segments` → the reader's highlight JSON on its own); and `extract` (`?extract` → the
static-extraction document alone, content as semantic HTML). `?viewer=` is the one key
that takes a value (its three tabs); everything else is a bare presence key, and the
absence of all is `run`. `?extract` is distinct from the `?crawler=true` *modifier*, which
embeds the same document in the run page rather than returning it alone. The server
(`server/index.mjs`) applies it on both the `apps/<name>/` route and any `.declare`
file path; the viewer requests boot the code viewer (`library/platform-apps/viewer`) on the named
tab, `segments` returns the highlight JSON, `file` answers a plain fetch with the exact
bytes, and `extract` compiles through the front-end and serves the extracted document.
The static host's service worker mirrors these, extracting `extract` **in the browser**
(`browser/boot-extract.js`) so the capability is at full parity without a Node server. See
`docs/system-design/capabilities.md` §5.

The highlighter is `compiler/src/highlight.ts` — a source-faithful scan that reuses the
language's own lexical shape (strings, `{ }` bodies captured whole, triple-quotes,
datapaths, comments), so it classifies exactly what the compiler tokenizes and a `{ }`
body's contents (regex included) never corrupt the scan. It splits a file into prose
segments (Markdown lifted from `/* */` comments) and code segments (`<pre>` HTML with a
role class per token, colored by the viewer's theme-aware `accents`). It runs live on
the server route and ahead of time via `declarec --highlight` (→ a `.highlight.json`).
Block comments are lexer trivia (`parser.ts`), so literate `.declare` files — prose in
comments, code between — both compile and view.

## Slimming

The production registry (`runtime/src/registry.ts`) is the name→class tables extracted
out of `instantiate.ts` — extracting them is what lets esbuild drop an unused class,
since the old static tables hard-referenced every one. `declarec` substitutes a **slim**
`registry.js` (only the used classes) via an esbuild `onLoad` plugin, so the modules
reachable only through a dropped class fall away with it.

The **used-set** (`usedComponentNames`, `compiler/src/declarec.ts`) is: static tree refs
(`referencedTags`, including component-valued members) ∪ class bases ∪ the root's own tag
∪ `{ }`-body `new X()` (a free-identifier scan) ∪ the `use` list. It is sound because
Declare has no reflective construct-by-value — every construction path is a compile-time
literal. `use [ … ]` is the top-level keep-list escape hatch for the one thing static
analysis can't see: a component built by name / from data with no static reference (see
[instantiation.md](instantiation.md) §8). On the flagship calendar, slimming drops the
rich-text engine for ~7.9 KB gzipped (9 of 18 runtime components kept). Rich text is the
only class large-and-optional enough to matter today; the mechanism is general for any
future one.

## Why the parser lives in `runtime/`, not `compiler/`

In OpenLaszlo the parser was compiler-only (server-side Java); the runtime just ran
precompiled JS. Declare differs fundamentally: it instantiates and compiles in the
browser, so the parser/checker/schema are part of the runtime foundation. `compiler/`
is only the Node-side orchestration layered on top, with a one-way dependency on
`runtime/`.
