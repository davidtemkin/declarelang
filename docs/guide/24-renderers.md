<!-- nav: Renderers and hosts -->
<!-- part: Where it runs -->

# Renderers and hosts

A Declare program runs unchanged in more places than a browser tab. This chapter is that
story, and it needs one distinction drawn cleanly first, because they are different claims:

> **A renderer paints the program. A host runs it** — owns the process, the
> window, and the input devices. Declare has four renderers across two hosts,
> and the program neither knows nor cares which it woke up in.

In the **browser host** there are three renderers. The **DOM renderer** — the
default — realizes each view as an element and leans on the browser: CSS paints
boxes, native machinery scrolls and selects, real text sits in real nodes. The
**canvas renderer** paints the whole program into a single `<canvas>`: one
element, its own compositor, its own hit-testing. Switching is a flag, not a
port:

```
…/calendar/calendar.declare?render=canvas     (URL)
declarec calendar.declare --render=canvas     (CLI)
```

A program can set the flag's default for itself, in a top-level
[`defaultFlags [ render = canvas ]`](declare-docs:language:defaultFlags). A game whose screen is all drawing,
redrawn every frame, does, and a request that names no renderer gets the canvas;
`?render=` and `--render=` still win over it. A program running as another's
`AppIsland` runs on the outer program's renderer, whatever its own flags say. A value the
flag does not take (`?render=cavas`) is an error, not the default.

The third needs no browser. The **Mac app** is a native macOS application, with its own
process, its own windows and real menus, that runs the same program file on a tree of Core
Animation layers. No web view draws the program; one appears only to show a `DOMIsland`'s web
content, between the program's own layers. The runtime speaks to the application over a bridge
of drawing and input operations; everything above that seam (the reactive graph, layout,
hit-testing, every constraint you wrote) is the identical code the browser runs, with the
reactive kernel linked in as native code.

Text, fields, scrolling, file panels, the clipboard and VoiceOver are the Mac's own.

A trackpad pinch arrives on the same wheel stream with the same `pinch` flag; a scroll consults
the same `onWheel` claims; [`rotation`](declare-docs:View.rotation) and
`backdrop = VisualFilter.frost(…)` land on the layer tree as they land on CSS. There
are two ways to use it: `declarec --platform=mac` builds one program as an application of its own, with
its own name and icon ([A Mac app](declare-docs:guide:packaging@a-mac-app)), and the development app,
Declare Mac, opens any program while you work on it
([Getting the Mac app](declare-docs:guide:renderers@getting-the-mac-app), below).

The fourth, the **GPU renderer**, is experimental: `render = gpu` runs the program in a
worker and draws it with WebGPU from a second worker, so the page's own thread only relays
input. It is switched like the canvas (`?render=gpu`, `--render=gpu`) and needs a browser that
offers WebGPU. Because the program runs in a worker, a script written for the browser
(`script [ host = browser ]`) cannot reach the page there, and such a program is refused
before it runs.

## What every renderer shares

The realization strategy is the *only* thing that changes. **DOM**: every view
is a `<div>` whose geometry Declare drives directly; hit-testing is the
browser's own, with the runtime resolving to the nearest handler-bearing view.
**Canvas**: one shared surface and a scene walk — paint order is child order,
hit-testing is the same walk in reverse, with the identical subtraction for a
ClipPath [`clip`](declare-docs:View.clip) that the DOM realization promises. **GPU** and
**Mac**: the same scene, as a tree of retained layers — drawn by a WebGPU engine in a
worker, or by Core Animation — with input walked by the same rules on the runtime's side.

[`draw()`](declare-docs:View.method.draw) is the same story on each: your drawing records once into a
display list, and each renderer realizes it its own way — the DOM renderer
rasterizes it into that view's own crisp, dpr-aware raster; the canvas renderer
replays it straight into the shared surface; the GPU renderer and the Mac app replay it
into a layer. One recording, realized four ways.

None of this is a slogan; it is *tested*. The **perceptual suite**
holds DOM and canvas renders of one program pixel-for-pixel within
anti-aliasing tolerance. The **Mac gate** holds the native host to per-program
baselines across a corpus of real apps — blends, frost, rotation, rich text.
And the **conformance oracle** asks every renderer the same behavioral questions —
where does this press land, what does this scroll move, what does the wheel-claim walk
decide, where does keyboard focus go — and requires byte-identical answers. DOM and canvas
answer it on every run; the Mac app and the GPU renderer answer it when asked
(`--mac`, `--gpu`), before a release rather than per commit, as do the behavioral suites
for islands, the desktop and the viewer. The experimental GPU renderer is not yet held to every
check the others pass.

## Where renderers differ

**Performance.** Once running, DOM and canvas are indistinguishable in latency, frame
rate and memory, because the reactive graph doing the work is the same. The canvas pays
its price once, at first paint — a whole scene rasterized at boot — and keeps one
advantage after that: the page stays a dozen elements however large the interface grows.
The GPU renderer moves the program's work off the page's thread altogether; it pays at
startup for its engine and the faces it draws with, a few megabytes before first paint.

**Accessibility and text.** In a browser, the DOM renderer is the accessible one:
text is real text (`selectable = true` opts a region into native
selection), fields are native fields, and every view that means something
carries its role, name and state for assistive technology to read
([Accessibility](declare-docs:guide:accessibility)). The Mac app gives VoiceOver the same tree through
the Mac's own accessibility interface. The canvas and the GPU renderer are one
opaque element each: a screen reader sees nothing inside. Static extraction narrows part of that gap for crawlers and
agents (`?extract` serves the settled content as semantic HTML, whichever
renderer), but for interactive assistive use in a browser, ship DOM.

**Input fields are native everywhere.** [`TextInput`](declare-docs:TextInput) in the canvas renderer
is not a simulation: a transparent **native** `<input>`/`<textarea>`
overlays the canvas, glued to its view's box every frame, so the caret,
IME, autofill, and selection inside a field are the platform's own. The GPU renderer puts
the same native field over its canvas while the field has focus. The Mac
app uses AppKit's own fields.
Text selection *outside* editables (a Markdown page) is native in the DOM and in the Mac app.

**Overlay effects are at parity.** Frosted surfaces — a menu's panel, a
dock shelf, translucent chrome — are the [`backdrop`](declare-docs:View.backdrop) attribute
(`backdrop = VisualFilter.frost(radius, saturation)`), and every renderer realizes it
natively: the DOM as compositor `backdrop-filter`, the canvas compositor by
sampling what has already painted beneath the view at composite time (the
painter's model makes that natural), the GPU renderer and the Mac app by sampling what
lies beneath through the same blur, in the same color space. The perceptual suite
holds DOM and canvas to the same tolerance as everything else, and the measured
cost of a frosted header over a scrolling canvas list is about a tenth of a
millisecond per frame.

**Islands split by what they host.** [`AppIsland`](declare-docs:AppIsland) embeds a child Declare
program; [`DOMIsland`](declare-docs:DOMIsland) embeds web content. The first needs only a place to
put a view tree, and the second a web engine to show the content in.

| | a child Declare app (`AppIsland`) | web content (`DOMIsland`) |
|---|---|---|
| DOM | yes | yes |
| canvas | yes — the tenant's tree joins the sealed surface, no element anywhere | yes — a positioned overlay above the canvas, the same mechanism a native field uses |
| GPU | yes — in the program's worker, composed into the scene as on canvas | yes — an overlay on the page, its handle's verbs relayed to the worker |
| Mac | **yes** | yes — the system's web view, between the program's own layers |

The desktop demo shows the first half on every renderer. Its dock, windows, menus,
and wallpaper are fully canvas-capable (the magnification sweep holds the same
~120 fps), and opening Calendar from the dock renders the whole app inside its
window — a child program with its own reactive graph — whether the host is the
DOM, the canvas, the GPU renderer, or the Mac app, where it runs natively with no DOM
anywhere.


### Getting the Mac app

Declare Mac is a tool for developers: it compiles and runs any program you give it. The repository
holds its Swift sources, not the built application, so you build it. That needs
Apple's command line tools, and macOS 14 or later to run it:

```bash
npm run build:mac
```

It installs to `/Applications` when that is writable, else `~/Applications`, else
beside its sources in `mac-host/`.
The built app carries the whole platform — compiler, library, the Inspector and the Viewer — so
only the *program* comes from elsewhere.

Once installed it opens a program by its URL, or a `.declare` file **anywhere on disk**: from its
File menu, from the Finder's Open With, dropped on the panel it starts with, or with
`open -a "Declare Mac" notes.declare`. Either way the app compiles it itself and keeps the result for
the next time. A file outside the tree still resolves its own
`include`s beside itself, so you can copy a program's folder to the Desktop and run it. It can
read your files, as a script run with `node` can; a program opened from a URL reads none.

To give a program to other people, build it as its own app instead
([A Mac app](declare-docs:guide:packaging@a-mac-app)). The
operational detail — the build chain, the stamp, the gates — is in
[The Mac host](declare-docs:operational:mac-host).

## Why the other renderers matter

A language that owns its whole semantics — with no substrate assumptions
leaking into programs — can retarget. That property already bought you the
canvas renderer, a GPU renderer and a native Mac application without a rewrite, and it is
the door to hosts that do not exist yet. But it pays inside the browser too: it is
*why* the perceptual and conformance suites can exist at all, and they are what
keeps every behavior in this guide meaning exactly one thing. The discipline
that makes the program portable is the same discipline that makes it
trustworthy.

## Choosing a renderer

Default to DOM: accessibility, native selection, and instant first
paint. Reach for canvas when the surface must be sealed and uniform — pixels
you can capture, composite, or ship somewhere a DOM cannot go — or when an
interface is so element-heavy that a constant-size page matters more than
first-paint speed. The DOM is the vehicle; the canvas keeps it honest —
pixel-parity against a second realization is what stops substrate assumptions
from leaking into the language. On a Mac, the Mac app runs a program as native software, with
nothing to choose in the program. The GPU renderer is for trying: a program's whole
interface drawn off the page's thread, with the cost at startup and the gaps that being
experimental means. And hold every choice loosely: the flag is
one word, and the program neither knows nor cares.

---

**What you can now do:** choose a renderer for what a surface needs, know what differs
between them and what never does, and run programs natively on a Mac.

[Next: **Embedding** →](declare-docs:guide:embedding)
