# The Mac host

The Mac app: a native macOS application that runs Declare programs — the same language, the
same standard library, the same compiler. It is a *renderer* (Core Animation layers
instead of DOM nodes or a canvas) with the Mac's own text, fields, scrolling, VoiceOver, file
panels and clipboard, not a different platform: nothing in a program knows which
one it is running on, and `npm run test:conform -- --mac` holds it to the browser renderers' answers.

**It is not bundled with this repo.** There is no `.app` in the tree and none is
committed — the Swift sources are tracked, the built application is a per-machine
artifact, the same split as `mac-host/winb`. You build it.

## Build it

```bash
npm run build:mac
```

Needs a Swift toolchain (Xcode or the Command Line Tools); the app runs on macOS 14 or later. One command, and it is the
only one — it walks the whole chain and then proves the result.

### What it builds, and from what

The app bakes a copy of the platform, and every piece of that is derived from the tree by
a different tool. The build walks the chain in order:

```
runtime/src, compiler/src  ──tsc──▶  */dist
*/dist                     ──build-boot, build-compiler──▶  bundles/declare-*.js
bundles/declare-compiler.js
  + runtime/dist, browser  ──build-mac──▶  mac-host/.build/bundles/declare-*-mac.js
mac-host/Sources           ──swift build, codesign──▶  <release bin>/DeclareMac
all of the above           ──build-mac-app──▶  Declare Mac.app
```

Then it **verifies** rather than assumes, because a build script that rebuilds some of its
inputs and copies the rest is how an app ships a runtime older than `runtime/src`:

1. no baked artifact may be older than an input it is built from, and
2. every baked file must hash-match the tree file it was copied from.

Neither alone is enough. `cp` stamps the copy with the current time, so a copy is always
newer than everything and mtime can only be trusted about the *tree*; and a faithful copy
of a stale artifact is still stale. A build that fails either check exits non-zero having
changed nothing — it assembles beside the destination and only swaps at the end, so a
failed build never leaves you without an app.

The artifact→inputs table lives in `tools/internal/build-mac-app.mjs`, and the bundle half
of it is *imported* from `tools/internal/bundle-freshness.mjs` rather than restated. That
matters: one copy of the pairing cannot drift from another.

The app's two bundles — the runtime with the Mac backend, and the one compiler wrapped for
JavaScriptCore — are build outputs of the app alone. They are written to
`mac-host/.build/bundles/`, which nothing commits, and the build stops if any piece it
bakes is missing.

`bash mac-host/bundle.sh` still works — it is a wrapper on the same build.

### Where it lands

The first writable of:

| | |
|---|---|
| `/Applications` | the usual place |
| `~/Applications` | when `/Applications` needs an admin this shell does not have |
| `mac-host/` | last resort, beside its sources; always writable |

Pass a directory to override: `npm run build:mac -- ~/somewhere`.

In the Finder, **Open With** on a `.declare` file offers Declare Mac. It registers as an alternate, so an
editor that claims these files keeps the double-click; where none does, a double-click runs the program.
To choose, select a `.declare` file, then Get Info > Open with > Change All. A program macOS has marked
as downloaded is asked about before it first runs (`Downloads.swift`); files fetched with `git` or `curl`
usually carry no mark. The question is about the program's own file, not the files it includes or the
other programs on disk it links to.

**There is one app per tree, and every harness drives it.** There is deliberately no
second "dev build": the release `DeclareMac` is a SwiftPM intermediate, never run directly.
The build scripts find it where `swift build -c release --show-bin-path` says, not through
SwiftPM's `.build/release` symlink, whose target moves between SwiftPM versions. The gates, the conformance suite and `test/mac-shell.test.mjs` all launch
the installed app (`mac-host/app.mjs` is the one place that answers "where is it?"), so
what they measure is what ships. A second tree on the same machine builds and drives its
own app under its own name (`DECLARE_MAC_APP="Declare Mac Overlay"`), with its own bundle
identifier and its own control pipe (`overlay-ctl.in` in the driving tree's
`declare-cache/tmp/mac/`), so it never touches the first tree's.

### The app is independent of the tree

Once built, **the app reads nothing from any Declare tree.** The compiler, the library and
the two chrome programs (the Inspector and the Viewer) all live in `Contents/Resources`,
laid out in the same relative shape as the tree, so the same URL joins resolve there
(`Bridge.platformBase` → `browser/mac-boot.js`). Hand the `.app` to someone with no
checkout and it compiles and runs programs.

The only thing it reads from outside itself is **the program** — which is the document,
not the platform.

It writes nothing outside its own caches, either, unless a rig starts it. A rig starts it
with `DECLARE_CONTROL=1` and names the control channel's file in `DECLARE_CTL_PIPE`, in
the rig's own tree (`mac-host/app.mjs` names it for every rig). The app then reads
commands there and writes beside it the files a rig reads, such as `declare-geom.txt`.
Started any other way, the app has no channel open and writes none of them.

### The toolchain id

The app carries one id, in two places: `Info.plist`'s `DeclareToolchain` and
`Resources/bundles/version.json`. Both are a **content hash of what this build baked**,
computed at bake time — not the tree's `bundles/version.json`, copied.

That distinction is load-bearing in exactly one of the two. The `Info.plist` stamp is a
record: `ctl platform` reports it and nothing branches on it. `version.json` is not — it
is the first of the three things the compile cache validates against
(`CompileService.swift`, *"WHAT MAKES A CACHED COMPILE STILL VALID"*), so it answers "does
this cached compile come from the platform I am running?".

That is a question about **the app**, which is why it is the app's own file and not the
tree's. The
tree's `BUILD_ID` is derive's, and it describes the app only when derive happens to have
run since the last edit; copy it on an underived tree and the app silently reuses programs
compiled by a *different* platform. Hashing the baked bytes makes that impossible by
construction rather than by remembering to derive — and the id is stable when the content
is, so a rebuild that changes nothing keeps the cache.

It also means **a mac build writes nothing into the tree.** The web's cache-busters —
`service-worker.js`, `index.html`, every `apps/*/index.html` — are derive's, never a
per-machine app build's. The dependency runs one way.

### Keeping it current

`npm run build:mac` rebuilds whenever anything the app carries has changed — the runtime,
the compiler, the library, the browser code, the Swift host, the kernel or the build
scripts — and does nothing when none has: it hashes those sources before building
anything. A library edit and a runtime edit are alike here. The web needs no build for a
library edit, because the dev server reads the library afresh on every compile; the app
carries its own copy, so it follows on its next build.

With the per-machine flag `.derive/mac-auto` (or `DECLARE_MAC_AUTO=1` for one run),
`npm run build:dev` brings the app up to date as its last step and smoke-tests it with one
launch. The flag is never committed. In a second tree, put the app's name in the flag file
(`Declare Mac Overlay`) and the automatic build makes that app instead of the first
tree's.

A harness's launch stays in the background: an automated host starts as an accessory app,
which the system does not bring forward, and keeps rendering behind other windows (the
control channel holds off App Nap; `ctl occlusion ignore` keeps a covered window painting).
A rig that needs the foreground asks for it with `ctl activate`. Whoever can write in that folder
drives the app, so it must belong to the person running the app and be writable by no other account;
otherwise the app does not listen. With no `DECLARE_CTL_PIPE` the channel is in the person's own
temporary folder. An app built from one program opens no channel and ignores every `DECLARE_`
variable, unless it was built with `declarec --platform=mac --test-channel`.

> **The platform is chosen when the app is built.** There is no way to point a built app at
> a different tree, and the build will not bake a stale platform — so when the runtime
> changes, rebuild. That is one command, and mostly incremental.

## What it opens

```bash
open -a "Declare Mac" ~/anywhere/notes.declare   # a file (or File > Open File…)
open -a "Declare Mac" http://…                   # a URL (or File > Open Location…)
```

Two sources, and the app picks by what it is given:

- **A `.declare` file, anywhere on disk.** Its own `include`s and assets resolve beside
  it; its library classes and the compiler come from *inside the app*. No dev server
  and no checkout needed — copy a program's folder to the Desktop and it runs.
- **A URL.** The program is fetched from wherever it is served and compiled on device,
  against the app's own library. This is the path `npm start` gives you.

**What a program can read.** A program opened from disk can read your files, as a script run with
`node` can, so read a downloaded one before you open it. A program opened from a URL reads no file on
the Mac, except one the person chooses, drops or pastes, until the window opens another program.

What a program from disk includes from a web address is part of it, and has the same access. It has
to come over `https`, or from this Mac (`localhost`): what comes over plain `http` can be changed on the
way, and is refused. (For any program, macOS lets Declare Mac load over plain `http` only from this Mac
and the local network.) An island is different: when an
`AppIsland` shows a program from a web address, files are closed to the whole window before that program
runs, because the two share one engine. That does not take back what the outer program has already read:
the web program could find it in memory. A refusal is logged as `[files] refused:` (`FileAccess.swift`;
`test/mac-files.test.mjs`).

In every case the *platform* comes from the app and only the *program* comes from
elsewhere. What a program compiled to is kept in the app's cache, so opening it again compiles
nothing. The compiler is loaded from `Contents/Resources` when something has to be compiled, and
let go again thirty seconds after its last use, with the memory it took.

## The window

```
‹ ›            Declare Calendar            View Source · Inspector
```

**While a program loads.** A window whose program takes more than half a second to fetch and compile
says "Opening …", with the system's spinner, until the program is ready. A quicker one never shows it.

**Escape in full screen.** The program has the key first. When nothing in it claims the key, the window
leaves full screen, as in a browser. A `KeyListener` hears the key without claiming it.

Three zones, each answering a different question — where you have been, what this window
is showing, and how you are looking at it.

**Back and forward** walk the programs this window has visited. A program navigates with
`app.openURL(url)` (or `app.openWindow(url)` for a window of its own); relative URLs
resolve against the program, the same rule its includes and assets follow.

The trail holds *programs*, so two things deliberately stay off it: Source mode, which is
a way of looking at the program you are on rather than a place you went, and a reload.
Both would make Back mean "undo the last thing I clicked" instead of "the program I was
on before" — a distinction that only matters when you are lost, which is exactly when you
reach for Back. `⌘[` and `⌘]`, matching Safari and the Finder (not `⌘←`, which is
line-start in every text field the Viewer's edit tab puts on screen).

**The title** is the program's `appName`, or its file name when it declares none.

**View Source** (`⌘U`) swaps the window to the Declare Viewer reading the program it was
running — reader, source, and an Edit tab with the program live inside. A state of this
window, not a second window: a viewer beside its subject leaves you managing two windows
to read one program. **Inspector** (`⌥⌘I`) mounts over the running program instead of
replacing it. They are mutually exclusive, and each shows a grey chip behind its name
while it is live — the one state that is still true after you look away, and so the one
that earns a mark of its own.

Both also live in the View menu, which is where the keyboard shortcut lives, where Help
search finds them, and what VoiceOver navigates. A harness reaches them with
`node mac-host/ctl.mjs chrome [source|inspector|back|forward]`, since the title bar is not
in the program's model coordinates.

## What it is not

**It does not yet make an application out of a program.** The Mac app runs Declare programs with
full language and library support, but it runs them as documents of its own: there is no way yet
to build one program as a standalone `.app` with its own name, icon and identity, ready to sign
and distribute. `declarec` has no Mac target. Nor does a program reach the system beyond what
the language offers everywhere: its own entries in the menu bar, the Dock, notifications or file
types of its own.

## Checking it

```bash
npm run test:mac
```

Rebuilds the Mac bundles, then runs the three-renderer conformance suite and the native
gate (every program in a corpus rendered natively and in Chrome, compared against a
recorded per-program baseline). Both need a dev server on `:8200`; each launches a host of
its own when none is running, or drives the one that is:

```bash
npm start &
DECLARE_CONTROL=1 "/Applications/Declare Mac.app/Contents/MacOS/Declare Mac" &
```

`DECLARE_CONTROL=1` opens the control channel the harnesses drive (`mac-host/ctl.mjs`).

**A driven window says so.** A harness names itself with `attach NAME` and ends with
`detach`; while it lasts, the title bar reads "Automated · NAME" and the window's content
refuses a person's clicks and keys (the title bar stays live; ⌘-keys pass). Pressing the
label offers to stop the run, after which the channel refuses that harness's acting
commands until it attaches again. A command that only reads (`geom`, `stats`, `trace`, …)
starts nothing; one that acts with no session attached starts an anonymous one, and
silence ends a session (30 s named, 5 s anonymous). `attach NAME input` lets real input
through, for a rig that posts system events. `ctl automation` reports the state.

**A locked or sleeping screen still runs the tests.** The display link stops while the
screen is locked or asleep, so the host keeps a stand-in clock: when a wanted frame has
had no display tick for 100 ms (or at once, once the display is known to be stopped), it
drives the same frame code at 60 Hz until the display link returns, and costs nothing while
the host is idle. Conformance, the shell and clipboard suites pass this way.
`DECLARE_NO_DISPLAY=1` starts the host without a display link, to reproduce it on demand.
What still needs the screen awake and unlocked: the native gate, whose captures go through
`screencapture`, and anything that measures.

**Timing is refused on the stand-in clock.** Frames it paces are not the display's — no
refresh paced them, nothing was shown, the machine is in its locked power state — so
`stats` and `maintrace` answer with an error instead of numbers when the stand-in ticked
since `statsreset`, and `ctl clock` says which clock ran (`display`, or `stand-in N`). The
interactive benchmark checks `clock` after each measurement and stops with the reason.
`DECLARE_STANDIN_OK=1` on the host lets `stats` through for a reader that wants only
counts, its clock line marked "not the display's timing".

**A hang is logged.** A watchdog thread logs any stretch over 250 ms in which the main
thread did not answer, with what it was doing — `[hang] main thread blocked 402 ms (in:
layer commit (2790 ops))`. Launch the host from a terminal to see it.

## When something is wrong

- **The app behaves like an older version of the platform** — it is one. Run
  `npm run build:mac`; it rebuilds every stale link in the chain and refuses to assemble
  an app from anything stale. `tsc` alone is not enough — the host runs its own build of
  the runtime, made by the app build, not `runtime/dist` — which is why this is one
  command rather than four.
- **`ctl platform`** answers where the compiler and library are being read from, and which
  toolchain is baked in. It is a `file://` URL inside the `.app`; anything else means the
  bundle was not assembled by the build.
- **Anything asynchronous started from the control channel never completes** — once the
  host goes idle its display link pauses and JavaScriptCore stops draining microtasks.
  Timers re-enter JS and still run; promises do not. Probe during boot, not after.
- **The design rationale** lives in `docs/system-design/native-host.md` — history and
  argument, not instructions.
