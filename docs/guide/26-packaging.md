<!-- nav: Packaging -->
<!-- part: Shipping and working -->

# Packaging for production

During development a program is an address: the dev server compiles it when you ask for
it ([Running and checking](declare-docs:guide:run-and-check)). To ship it to users, you
package it: `declarec` builds one program, ahead of time, into a folder you can put on any
static host, with no compiler, no library and no server behind it. This chapter covers
what goes in that folder, what crawlers read from it, and how a program states what its
package must carry.

> **A package is self-contained. What the source names travels automatically; what it
> does not name, the program declares in `ship`.**

## Three ways to run a program

There is one compiler, and the three ways to run a program differ only in *where the
compile happens* and what sits on the host beside your app:

- **The dev server** compiles each program when it is requested — `npm start` in the
  repository, `npx declare-dev` in your own project — and you browse to the program URL. Every source is on disk and
  an edit shows on the next reload. This is how you work.
- **A static site** is the same tree served as plain files — GitHub Pages, any bucket, no
  Node anywhere. A service worker makes every program URL work, the curated pages load
  from precompiled programs committed beside them, and anything else compiles in the
  page on first visit, cached after.
- **A package** is one app, built ahead of time into a folder you can put on any static
  host and nothing else. This is what you ship to users, and what the rest of this
  chapter is about.

## What a package is

```bash
npx declarec apps/calendar/calendar.declare
```

The build is written to `dist/web/` beside the program, or to the folder `-o` names. (The same
command makes [a Mac app](declare-docs:guide:packaging@a-mac-app), in `dist/mac/`.) The folder that comes out is self-contained. It needs nothing outside itself — no
compiler, no source library, no server — and nothing beyond it is ever asked for:

- **`index.html`**, which boots the app, and asks at once for the web fonts its first screen uses;
- **`app.<hash>.js`**, one file carrying the runtime, the program with every `{ }` body
  already a function, and the page host that runs it — the address bar and Back, islands,
  the window title. It holds only the classes your program can construct and one
  renderer (DOM, `--render=canvas`, or the experimental `--render=gpu`, whose build adds its
  worker's and compositor's modules, its WebAssembly engine and the faces it draws with), and
  one reactive kernel — the WebAssembly one by default, or
  with `--kernel=js` the JavaScript one, about 9 KB gzipped smaller and somewhat slower on
  view-heavy work. For the flagship calendar it is about
  <!--stat:calendar.wireKB-->226<!--/stat--> KB gzipped, the figure the homepage reports;
- **your program's folder, swept in** — its data, images, fonts, anything beside the
  `.declare` file — minus its sources and its `tests/` folder of verify fixtures;
- **the files its `ResourcePath(…, true)` calls name outside that folder** — a shared component's pictures, a
  library class's own files — collected by the build from the paths themselves, with
  nothing written for them ([Where a file is](declare-docs:guide:media@where-a-file-is));
- **`BUILD.json`**, what the package was built from, so a committed build can say whether
  it is current.

On the dev server, `?build` on any program URL builds the same package and serves it,
so you can try it before you deploy it. `--crawler=true` bakes the extracted document into
`index.html`, for a page that should be indexed.

A program can set any of these flags for itself, in a top-level
[`defaultFlags [ … ]`](declare-docs:language:defaultFlags) block — `defaultFlags [ render = canvas ]` for a game
drawn every frame, `defaultFlags [ crawler = true ]` for a page that should always be indexed. A
modifier given to `declarec` (`--render=dom`), or on the request (`?render=dom`), still wins.

## What your program says it needs: `ship`

A build reads your source for everything a literal names: the classes the tree uses,
the files in the program's folder, the file or folder every `ResourcePath(…, true)` call names, the programs
an island's [`program`](declare-docs:AppIsland.program) names. Every path resolves in a
package exactly as it does on the dev server.
What no literal says, your program states in one top-level block. The desktop's reads:

```declare-fragment
ship [
    islands = ["../../library/platform-apps/viewer/viewer", "../calendar/calendar",
               "../birds/birds", "../marketmap/marketmap"],
    files = ["desktop.declare"]
]
```

Its dock opens those four programs from a computed `program`, so the build could not read
them from the tree; and its Viewer window displays the desktop's own source, which is
not otherwise part of the app. Each member is a fact about the program, never a build
option:

| member | the program | the package carries |
|---|---|---|
| `islands` | mounts these by a computed `program` | each one compiled ahead, in `programs/` |
| `files` | reads these, and no literal names them or they sit outside its folder | a copy of each in `files/`, answered at the address the program asks for — its own paths are untouched |
| `compiler = true` | compiles source while it runs — live editing, programs typed in | the compiler and the library's source, fetched on the first compile |
| `inspector = true` | answers questions about itself where it runs | the Inspector, the `__declare` bridge, source positions, and error sentences |

A `.declare` file in `files` arrives ready to read: the build adds its highlighted form,
so the Viewer in the desktop's package shows its source exactly as it does on the site.
A block may sit before or after the root, and a class can carry its own — a help
panel that reads a docs model states that file where it lives — and the program's block
is the union. The dev server and the static site hold every source and a compiler, so
they read none of it. The reference's page for the `ship` form has the rules.

## Apps inside your app

An [`AppIsland`](declare-docs:AppIsland) runs another whole program inside yours, in your runtime — the desktop's
windows are the example. Each program your app can mount travels with everything it
would carry if it were packaged alone: its compiled program, its folder's data and
assets, its own `ship` block. That holds however deep the nesting goes, and each program
ships once, however many hosts name it — a program that embeds itself included.

A tenant's paths, data included, resolve in its own program's folder
([Embedding](declare-docs:guide:embedding@the-boundary-provides-exposes-and-post)), in the
package as on the site: the files it reads are there at the same paths. An island inside a
tenant is named from that tenant's folder, at any depth.

A package carries no compiler unless its program says so. An island that names a
program the build never compiled is a reported error at the moment it mounts, naming the
entry to add — never an empty box.

## Checking a package

Serve the folder alone, with any static file server, and use the app:

```bash
cd dist/web && python3 -m http.server 8000
```

A request that fails is the whole diagnosis: a 404 names a file the program reads that
it did not declare — add it to `files`, or to `islands` if it is a program. Errors in a
package carry a code in place of their sentence; `npx declare-help <code>` gives the sentence
back. [Building for production](declare-docs:operational:building) is the reference for
the build's flags and layout.

## Browsers

A package runs on Safari and iOS 16.4 or later, Chrome and Edge 94 or later, and Firefox 93
or later: about 98% of the browsers people use today. That holds for a DOM build and a
`--render=canvas` build alike. Below Safari 18, a canvas build draws text without its
`letterSpacing`; everything else is the same. A `--render=gpu` build needs a browser that
offers WebGPU, and says so in place of the program where there is none.

The same floor covers your own `script` code, which is bundled with the program: any
JavaScript those browsers run is fine to write there.

## A Mac app

`--platform=mac` builds the same program as a Mac application of its own, with its own name and icon:

```bash
npx declarec apps/calendar/calendar.declare --platform=mac
```

This writes `dist/mac/Declare Calendar.app`. It runs that one program, compiled ahead and held inside
the app with its data, its images and the programs its islands name, exactly as a web package holds
them. There is no compiler in it and no browser. It runs on macOS 14 or later, on Apple silicon and
Intel. Building it needs a Mac with Apple's command line tools (`xcode-select --install`); the first
build also compiles the native host, which takes a minute or two, and later ones reuse it.

What the app is called and how it looks to the system go in a `platforms/` folder beside the program.
All of it is optional:

| file | what it holds |
|---|---|
| `platforms/app.json` | the app's facts, below |
| `platforms/icon.png` | its icon: one square picture, 1024 × 1024, with the rounded shape and margin a Mac icon has |
| `platforms/mac/Info.plist` | any other key of Apple's, added to the ones the build writes |
| `platforms/mac/entitlements.plist` | any entitlement the app needs beyond the one the build gives it |
| `platforms/mac/icon.icns` | a finished icon, used in place of `icon.png` |

```json
{
  "name": "Declare Calendar",
  "identifier": "com.example.calendar",
  "version": "1.0.0",
  "copyright": "© 2026 Example",
  "category": "productivity",
  "window": { "width": 1100, "height": 760 },
  "mac": { "build": 14 }
}
```

A fact under `mac` applies there only. The `platforms/` folder is never copied into a build, but keep
passwords and signing keys out of it all the same.

**The window.** The app has one window. It first opens in the middle of the screen, at the size
`window` gives, else the `width` and `height` the program's `App` states as numbers, else 1100 × 760;
a size larger than the screen is reduced to fit. After that it opens where the person left it. A
`minWidth` and `minHeight` on the `App`, or in `window`, are the smallest the window can be made.
Closing the window quits the app.

**What it can read and keep.** The app reads the files inside it and the ones a person chooses, drops
or pastes; no other file on the Mac. It loads data over `https`, and plain `http` only where your
`Info.plist` allows it. A dataset's
[`storage`](declare-docs:guide:data@data-kept-on-the-device) is kept with the app's own data, from one
launch to the next.

**Signing it.** The app is built signed for the Mac it was made on. To give it to other people, sign it
with a Developer ID certificate from Apple, then have Apple notarize it:

```bash
npx declarec calendar.declare --platform=mac --sign="Developer ID Application: Your Name (TEAMID)"
```

The hardened runtime that notarizing requires is already on, and the build prints the three commands
that send the app to Apple and attach the answer.

## What crawlers see

A Declare page is not an empty `<div>` waiting for JavaScript. **Static extraction**, built into the
compiler, boots the program headlessly to its settled state and serializes its real
content as semantic HTML: actual headings, paragraphs, links. The crawl follows your
app's own links — literal fragments and handler writes alike — and emits one document
at the program URL: the default location's content, plus a section per reachable
location. Discoverable = linked, exactly like the web, and that includes the links in a
closed menu or sheet: an overlay that is not open contributes its links (and nothing
else it holds) as the page's navigation, the way a site's nav menu is how its pages are
reached. Append `?extract` to any
program URL and read what a crawler gets; `declarec --crawler=true` bakes it into the package's
`index.html`.
(Try it on the birds guide. Because every tile is a [`link`](declare-docs:View.link), the crawl walks the
shelf to all fifty bird pages, prose and all. It also finds the quiz *room* —
that is an address — but not a single question, score, or answer, because a
round lives in a waypoint and the crawl boots every address at its declared
starting waypoint — the rule from [URLs, links and history](declare-docs:guide:urls@what-crawlers-see),
enforced by the build.)

Two honest rules. Crawlable data is **build-time data** — a relative [`DataSource`](declare-docs:DataSource)
URL is your app's own material and extracts fine; an absolute URL is the network,
and the crawl refuses *loudly*, naming the fix, rather than emit a silently thinner
document. And the crawl walks **addresses only, at the declared starting waypoint**:
content you want indexed must derive from the [`address`](declare-docs:Location.address), never from the [`waypoint`](declare-docs:Location.waypoint) — which
is the stranger test again, because crawlable and shareable are the same property
wearing different hats.

> **From React:** compare the apparatus this retires — SSR, hydration, the
> server/client component split, the rendering service that runs it. Extraction is
> a *compile step*, not a runtime: this site, its live-editing pages included, is
> crawlable from GitHub Pages with no server at all. The simplification isn't a
> missing feature. It's a whole layer the architecture never needed.

---

**What you can now do:** build a self-contained package, bake in the document crawlers
read, declare what a package must carry beyond what the source names, and check that it
runs on its own.

[Next: **Writing with an LLM** →](declare-docs:guide:with-an-llm)
