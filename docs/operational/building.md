# Building for production

For deployment you do not want a compiler on the critical path. `declarec` precompiles an app
at build time and emits a self-contained, static directory — the Declare analogue of a
bundler's production build.

```bash
npx declarec apps/calendar/calendar.declare                  # the web: dist/web/
npx declarec apps/calendar/calendar.declare --platform=mac   # a Mac app: dist/mac/
```

This page is about the web build. The Mac app is in the guide,
[A Mac app](declare-docs:guide:packaging@a-mac-app).

## What it emits, and why it's small

The output is a directory with an `index.html`, a content-hashed `app.<hash>.js` (with `--render=gpu`, also the worker's and the compositor's bundles, the engine's `.wasm` and a `fonts/` folder), the files
beside your program copied alongside it, and whatever the program's `ship` block names
(below): a `programs/` folder with one compiled program per island, a `files/` folder for
what it reads from elsewhere, the compiler and the library's source when it compiles at run
time.

**What is copied.** Everything in the program's folder, at the same paths, so a relative
URL the program asks for (`data/rows.json`, `fonts/face.woff2`) finds its file. These stay
behind:

- `.declare` sources, which are compiled into the bundle;
- `tests/`, the program's verify fixtures;
- `scratch/`, yours for anything that should never ship: notes, probes, experiments,
  reference images, a design you are working from;
- `README.md`, `CLAUDE.md` and `AGENTS.md`, written for whoever works on the program. One the
  program shows is named in `ship [ files ]`; any other `.md` file is copied, and the build
  lists it, since anyone can read it there;
- `platforms/`, what a Mac app's build reads (its name, its icon);
- `dist/`, `prebuilt/` and `node_modules/`;
- dot-files and dot-folders;
- an output folder inside the program's folder.

Each file ships once. A file `ship [ files ]` names inside the program's folder is already
in the copy, at the path the program asks for, so it is not shipped again.

**The output folder is emptied first**, so nothing from an earlier build survives. The
build only does that to a folder it made: one that is absent, empty, or holds an earlier
build (its `BUILD.json`). Any other folder is refused, as is the program's own folder or
one that holds it, so a mistyped `-o` can't empty a folder you care about.
Deployable to any static host, as a folder that needs nothing outside itself. On the flagship calendar it lands
around **<!--stat:calendar.wireKB-->226<!--/stat--> KB gzipped** — and that is the figure the
homepage prints, measured on the build its own calendar page ships. The module carries
everything a page needs and nothing else: the runtime's run path, your program, and the web
host — the URL and history mirror (`app.location`'s address ↔ the fragment, its waypoint ↔ the entry, Back and Forward), island
mounting, the page title, and a live edit's compiler fetched lazily should the page ever ask
for one. Five things keep it small:

- **Precompile.** Parse, resolve, and typecheck happen once, now; the program ships as a JSON
  string parsed at boot, with source positions stripped, and every `{ }` body already a
  function — no `new Function` at startup, and no `eval` needed at all.
- **Run-path only.** esbuild bundles the runtime's render path and tree-shakes the rest — the
  parser, checker, and typechecker never ship.
- **One backend.** The one `--render=` names (`--render=canvas` for the single-`<canvas>` renderer),
  else the program's own (`defaultFlags [ render = canvas ]`), else DOM; only the chosen one
  is bundled.
- **Slim registry.** Only the classes the app can actually instantiate are included. If a
  class appears *nowhere* statically (built by name from loaded data), keep it with a
  top-level `use [ Name ]` list, or slimming will drop it.
- **Coded errors.** Error *prose* is developer text — you read it once while building. A
  production build ships the code instead (see below); the sentences stay in dev.

## What the program says it needs: `ship`

A build reads the source and collects what it can see: the classes the tree names, the
island programs a literal `program` names, and the files beside the program (above). What it
cannot see, the program states, in one top-level block — each member a fact about the
program, never a build option:

```declare-fragment
ship [
    islands = ["player", "queue", "../settings/settings"],
    files = ["../../docs/model.json", "app.declare"],
    compiler = true,
    inspector = true,
]
```

| member | says | the build ships |
|---|---|---|
| `islands` | an `AppIsland` may mount these when its `program` is computed | `programs/<hash>.json` per name — compiled ahead, fetched when an island first names one |
| `files` | the program reads these from outside its folder, or from a folder that stays behind | `files/<hash>.<ext>` per path; the entry maps each URL the program will ask for to its copy, so the program's own paths are untouched. A `.declare` source also ships its highlighted reader segments, so a viewer asking `?segments` reads it as it would on the site |
| `compiler = true` | the program compiles source at run time — live editing, programs typed in | `bundles/declare-compiler.js`, `bundles/compile-worker.js`, `library/` — the distro's layout inside the folder, fetched lazily on the first compile |
| `inspector = true` | the program answers questions about itself in production | the Inspector as a compiled program, the `__declare` bridge, source positions, error prose. Not the compiler: the Inspector's evaluate strip says so when it needs one |

An included class may carry its own block — a help panel that reads the docs model says
so where it lives — and the program's merged block is the union. The dev server and the
static site, which carry every source and a compiler, read none of this.

### Apps inside the app

An `AppIsland` mounts another Declare program inside yours — the desktop's windows, a
player in a panel. The tenant runs in your app's runtime, as its own app, so the build
carries three things for it: its compiled program, any classes it uses that yours
doesn't, and everything it would carry if it were packaged on its own — its data and
assets, and whatever its own `ship` block names. `declarec` does both for every island program it can name: a literal
`program = "player"` is found in the tree; a computed one is in the `ship` block. Names are
spelled as `AppIsland.program` spells them — a path relative to your program. Each is compiled ahead — the same compile, the same checks — and
written as `programs/<hash>.json`, fetched the first time an island names it and
instantiated in the running app. A build carries no compiler unless the block says so, so
an island naming a program the build did not produce is a reported error at run time,
naming the fix — never a blank box.

**Transitively, once each.** A tenant's own islands come along too, with their data, so a
window hosting a program that hosts another works in the package as it does on the site.
Programs are keyed by file: one named by several hosts, or reached through a cycle — a
program that embeds itself — is compiled and shipped once, and the walk ends. A tenant that
compiles at run time (`compiler = true` in its block) puts the compiler aboard its host.

**Where a tenant's paths resolve.** A tenant is written as if it ran alone: every path it
writes, its data included, resolves in its own program's folder, and the package maps each
of those addresses to the copy it carries. A host hands its tenant a file through
`island.islandPath(path)` — the desktop hands its viewer `desktop.declare` that way. An
island's program is named from the folder of the program that names it, at every depth: the
page's own islands from the page program's folder, an island inside a tenant from that
tenant's.

**What a `ResourcePath(…, true)` call names.** Such a call is relative to the source file it
is written in, and the compile lists the file or folder each one names. The build carries
those that lie outside the program's folder — a shared component's pictures, a library
class's own files (answered under `library/`) — in `files/`, through the same map. A call
whose path is computed (`ResourcePath("plates/" + :file, true)`) brings the folder its
leading text names; that reading decides only what is carried.

### Errors in a production build

Runtime errors still throw, still stop what they should, and still carry every value they
computed — only the sentence is replaced by a code:

```
[Declare E3A14CE] /nope/deep, '/nope' is missing
```

The path and the reason are right there, and `declare-help E3A14CE` gives the sentence back:

```
E3A14CE — a runtime error. Its message:
  '…' addresses nothing — …
  thrown at data.ts:389
```

A code is derived from the message itself, so it is stable across releases that don't reword
it, and a reworded message gets a new code. `declarec --debug` keeps the full sentences — as
do the dev server, the live-compile pages, and every test run, which is where you meet these
errors in the first place. An app's own text is never coded; the platform's is, wherever it could
reach a person, a `DataSource`'s `.error` included. So an app says why a request failed in its own
words, chosen by `failure`, never by showing `.error`.

The same treatment covers every developer diagnostic, not only the thrown ones: a contained
`[Declare] …` report (a layout refusing a child, a handler removed from the clock), the
checker's type expectations, a production stub's own refusal when a slimmed-out module is
called, the reasons a hit trace or a virtualizer records. In the runtime source these reach
their reader through a helper rather than a `throw`, so they carry the `diag` tag
(`runtime/src/errors.ts`) — an identity join in dev, and the author's declaration to the strip
that the sentence is a diagnostic. The strip codes what a constructor names, never what a
string looks like, which is what keeps app copy safe.

## Flags

| flag | effect |
|---|---|
| `-o <dir>` | output directory (default `dist/web`, or `dist/mac` for a Mac app) |
| `--platform=web\|mac` | what to build: a folder for a web host (the default), or a Mac app |
| `--sign="…"` | with `--platform=mac`: the certificate to sign with |
| `--render=canvas` | canvas backend instead of DOM (`--render=dom` the reverse); `--render=gpu` (experimental): the program in a worker, drawn with WebGPU — three bundles, with the engine and its faces beside them |
| `--crawler=true` | bake the extracted static document into `index.html` (crawlers read it; the client clears it at boot) |
| `--kernel=js` | carry the JavaScript reactive kernel instead of the WebAssembly one: about 9 KB gzipped smaller, the same results, somewhat slower on view-heavy work and at startup on phones. `wasm` is the default |
| `--extract` | also write the static document standalone as `<name>.extract.html` |
| `--debug` | a **debug build**, the kind the dev server serves: the program verbatim, positions, prose, the Inspector, no slimming. For a program that needs some of that *in production*, declare it — `ship [ inspector = true ]` |
| `--sizes` | after the build, report what it is made of and what each part weighs (below); with `--json`, the report alone as JSON |
| `--quiet` | suppress progress output |

A program's own [`defaultFlags [ … ]`](declare-docs:language:defaultFlags) block sets its defaults for
`render`, `crawler` and `kernel`; a modifier given here wins over it, so `--crawler=false`
turns off a crawl the program's block asks for. They are spelled `--name=value`, with the
same names and values as in a URL and in the block ([Modifiers](declare-docs:operational:flags)).

## What a build weighs: `--sizes`

`--sizes` accounts for every byte the build ships, compressed:

- **The parts.** The program (its declarations, its App's tree, its precompiled
  bodies), the runtime, the kernel and the page — and for a `--render=gpu` build, the
  engine and the faces it draws with.
- **Every file the program was made from**, and how it came in: the program's own, named
  in an `include`, pulled in for a class it declares (and which file named that class),
  or provided by the library (the focus ring with any control, the tooltip with any
  `tooltipLabel`). Under each file are its declarations and what each weighs.
- **Every runtime module**, with the capability that brought it aboard and what in the
  program asked for it (as `--why` gives).
- **The runtime by part**: its core in blocks (views, input, drawing, the renderer …),
  each capability the program brought in and why, and each it left out with what it would
  add (its modules minified and gzipped alone), the development tools apart.

```bash
npx declarec apps/calendar/calendar.declare --sizes
```

The parts are measured. Within a part, a piece's figure is an estimate, because gzip
compresses each piece against its neighbors and no piece has a compressed size of its own:

- A declaration's figure is what removing it would save: the program compressed with it,
  less the program compressed without it, scaled so the pieces sum to the program.
- A module's figure is its share of the runtime's bytes.

The dev server answers the same report as JSON at the program's address with `?sizes`, and
presents it in the Viewer's Sizes tab, `?viewer=sizes`
([the dev server](declare-docs:operational:dev-server)); the tab shows the runtime by part,
not module by module. On a static host the service worker answers `?sizes` for each
prewarmed program from a report the derive step stores beside its other artifacts.

## Two ways to deploy

- **Host the distro** — serve the repo as-is; every app compiles on request (Node) or in the
  browser (static host + service worker). This is what runs every program in the tree that
  is not one of the site's pages.
- **Ship a build** — run `declarec`, deploy `dist/web/`. One app, no compiler at run time.

**Prewarm** is a third, separate thing: the distro's curated apps also ship *precompiled
program artifacts* (`bundles/cache/`), which the distro's own pages and islands load into
the platform runtime already on the page — no compiler, no parse. It keeps the
compile-on-request model fast; it is not a `declarec` build, and the figure above is not
measured on it. The three arrangements — the standalone build, the dev server, and the
static distro — are laid out in [Running & hosting](../system-design/hosting.md). The
concepts are [Packaging for production](declare-docs:guide:packaging); this page is the commands.
