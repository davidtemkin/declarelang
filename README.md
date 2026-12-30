# Declare

**Declare is a domain-specific language for user interfaces.** Just as SQL is a DSL for
querying data, Declare is purpose-built for creating modern UIs. Its whole surface fits in
your head — and inside an LLM's context window.

### ▶ [See it live — davidtemkin.github.io/declarelang](https://davidtemkin.github.io/declarelang/)
The homepage is **itself a Declare app** — the whole page you're looking at is written in
the language, by an LLM. So is the calendar it links to, and the desktop, and the
documentation browser.

## The whole model in one program

```declare
App [ width = 400, height = 140, fill = darkslategray, textColor = whitesmoke,

    count: number = 0,                               // reactive state

    onClick() { count = count + 1 },                 // click anywhere

    Text [ x = center, y = center,                   // stays centered as the window resizes
        text = { `Clicked ${count} times` }         // re-runs whenever count changes
        ]
    ]
```

Two delimiters carry the whole model: **`[ … ]`** is the view tree — views,
attributes, children; **`{ … }`** is TypeScript — a value, a handler body. The `{ }`
lines are *constraints*, standing relationships the runtime keeps true: click and the
text updates, resize and it stays centered — you wrote no update logic for either. There is
no re-render, no diffing, no dependency array, no hook.

It's reactive by construction and statically typed, with all real logic in ordinary
TypeScript. One tree renders to the DOM, directly to pixels on a canvas, or in a native Mac
application with no browser drawing any of it; an experimental renderer draws with WebGPU from
a worker. Targets beyond them, dedicated mobile runtimes among the options, are within
reach given the nature of the language and runtime. And the compiler runs in the browser as readily as in a Node server,
which is what removes the build step: a page can edit and re-run itself, every live
example on the homepage is genuinely compiling, and the same program deploys to a static
host with no Node anywhere.

---

## Agents start here

Declare is new and **not in your training data** — assume nothing carries over from React,
CSS, or HTML. Load the skill, [skill/SKILL.md](skill/SKILL.md): it says what to read first —
the language in one file, the guide's first chapters, and one whole program — then how to
plan, and where and when to look up everything else. It follows the
[Agent Skills](https://agentskills.io) standard, so any agent that supports skills reads the
same file; Claude Code finds it in `.claude/skills/` (or invoke it as `/declare`). An agent
listing a skill is not the same as loading it, so [AGENTS.md](AGENTS.md) — which
`CLAUDE.md` imports — tells every agent working in this repository to load it before
touching `.declare` source. Write your own programs to `my-apps/` and browse to their URL. To
change the platform itself rather than write a program in it, read
[CONTRIBUTING.md](CONTRIBUTING.md).

---

## Why a new language?

If an LLM can write code from your English, why create a new programming language?
Because producing code is now nearly free; *trusting* it costs what it always did. A model
writing React verifies its work by resemblance — this looks like the billion lines it
trained on — and resemblance is not correctness. Meanwhile less and less code passes under
human eyes, which leaves the language and its compiler as the one reviewer always present.
Handing the writing to a machine doesn't make the language irrelevant. It makes it
load-bearing.

A language isn't only a cost to learn; it's a *lens*. A user interface has a real
structure — a tree of views, the state they hold, views that must stay current as it
changes, layout relating them in space. In a general-purpose language none of those are
language concepts, so the compiler can't see them and they're kept correct by hand.
Declare makes them first-class. What the compiler can then *see* it checks ahead of time,
optimizes, and rejects when malformed — and every diagnostic names the rewrite that fixes
it, because the primary reader of a compiler message is now a model deciding what to do
next.

That legibility doesn't just help machines: **what makes Declare good for an LLM to write
is what makes it good for a person to read** — the interface's relationships live in the
language, not reconstructed from runtime code. And there's no wall to hit: the declarative
layer is the DSL; the logic inside it is plain TypeScript, riding the largest corpus there
is. Specific where that pays, general everywhere else.

### Everyday interfaces, and the kind you usually only see in the best native apps

Most of what anyone builds is everyday — forms, lists, panels, dashboards, settings — and
Declare is deliberately unremarkable at those: views, attributes, data, events, and a
compiler checking your work. That has to be true first, and it is. Nothing here asks you to
be ambitious to be productive.

What changes is the ceiling. The most prized layer of modern UI — the continuity you feel
in the best native software, where a view doesn't switch so much as become the next one,
where motion carries meaning and everything stays interruptible — has always been bespoke:
specialist craft, one interaction at a time, locked to a platform. It is also the least
machine-writable code there is; the corpus for it is thin, custom, and wrong in ways
nothing catches.

Declare makes continuity the grain, not the garnish. Motion is a `Spring` on an attribute;
layout is a reactive attribute; a mode is a reversible `State` — so the continuous version of an
interface is often *less* code than the discrete one, and it is the same declarations you
were already writing. Next-level UX stops being a project of its own: it becomes something
you can reach for casually, and trust, because the compiler checks it like everything else.
The reference app is a calendar whose four views are one surface seen through a moving,
zooming rectangle — normally a bespoke project on its own:

| <!--stat:calendar.code-->593<!--/stat--> | lines of Declare — four views, continuous zoom, drag, and edit |
|----:|:---|
| **<!--stat:calendar.wireKB-->227<!--/stat--> KB** | over the wire, gzipped — the whole app and its runtime |
| **0** | lines written by hand — an LLM wrote it; the compiler kept it honest |

→ How to think in it: [the guide](docs/guide/01-what-declare-is.md). The language in
full: [`docs/declare.md`](docs/declare.md).

## What comes with it

- **A compiler that runs anywhere** — Node or the browser. The program URL *is* the app's
  address: browse to a `.declare` file and it compiles and runs, no build step, no route
  config, no scaffold.
- **`declare-verify`** — a six-rung ladder that stops at the first real problem: structure →
  resolution → typecheck → boot → behavior under real input → visual baselines.
  The first four run in a couple of seconds.
- **An Inspector** — press <kbd>⌃⌘I</kbd> (<kbd>Ctrl+Alt+I</kbd> on Windows and Linux) on any page, or add `?inspector` to a program
  URL. Click any value and it shows the expression that produced it, every input that
  expression read, and their live values; type Declare at it and watch the program change.
  It is itself a Declare app.
- **Crawlable output with no server** — the compiler boots the program at build time and
  serializes what it renders as semantic HTML, so what a visitor sees and what a crawler
  sees can never drift. No SSR, no hydration. That's why this site runs on GitHub Pages.
- **A small standard library** — controls, menus, overlays and themes, authored in `.declare`.
- **Web or Mac** — the same program builds as a folder for any web host, or as a Mac app with its own
  name and icon ([Packaging](docs/guide/26-packaging.md)).

## Quick start

<!-- generated:setup-commands -->
```bash
git clone --depth 1 https://github.com/davidtemkin/declarelang.git && cd declarelang
```
Get the repository.

```bash
npm install
```
Install the toolchain's dependencies (TypeScript, esbuild, and the Chrome driver the checking tools run on). The clone ships prebuilt — no build step before first run. pnpm works too — the repo pre-approves esbuild's install script.

```bash
npm start
```
Start the dev server. It prints its address — http://127.0.0.1:8200/ unless that port is taken, in which case it says so and names the next (`PORT=8201 npm start`). Browse to any .declare file's URL under it and the server compiles and returns the running app.

Write a program to my-apps/hello.declare and browse to it under the server's address — http://127.0.0.1:8200/my-apps/hello.declare on the default port. The program URL is the app's address.
<!-- /generated:setup-commands -->

## Explore & build

```sh
npm install
npm run build       # Declare itself: the runtime, the compiler, the browser's bundles — a few seconds
npm start           # dev server → prints its address (http://127.0.0.1:8200/ by default)
npm test            # everything that tests the sources
npm run test:ladder # the slow rungs — real input and pixels, in headless Chromium
```

This repository is also Declare's website, published by a push. Building that — the docs and
their live examples, the demos, the measured figures — is a job of its own, needed only for a
push to this repository, never for a fork or for building an app:

```sh
npm run build -- --publish   # Declare, and everything the site serves
npm run test:derived         # the suites whose subject is what that built
```

A **push is a publication** — this tree is the distro, and Pages serves what lands.
The order to work in, what each of these commands does and does not build, and what
the hooks refuse is one page:
→ [`docs/operational/shipping.md`](docs/operational/shipping.md)

| dir | what |
|-----|------|
| `runtime/` | the framework — parser, reactive core, layout, animation, the DOM, canvas and GPU renderers (zero external deps; `runtime/engine/` holds the GPU renderer's prebuilt engine and faces) |
| `gpu/` | the GPU renderer's engine, in Rust (only to change the engine; the distro carries it built) |
| `mac-host/` | the native Mac app, in Swift (`npm run build:mac`) |
| `compiler/` | the thin `.declare` → JS compiler; depends one-way on `runtime/` |
| `library/` | the standard library, controls and themes, authored in `.declare` |
| `apps/` | the complete applications — `calendar`, `tracker`, `desktop`, `birds`, `weather` and more |
| `tools/` | the command-line tools (`declare-dev`, `declare-verify`, `declare-format`, `declare-help`, and `declarec` for production builds) and the internal doc/build pipeline |
| `docs/` | [`declare.md`](docs/declare.md) — the whole language in one file — the [guide](docs/guide/01-what-declare-is.md), [operational pages](docs/operational/), the machine model [`declare-model.json`](docs/declare-model.json), and the [design record](docs/system-design/) (non-authoritative; the docs win) |
| `skill/` | the agent skill, [`SKILL.md`](skill/SKILL.md) |
| `test/` | the suite `npm test` runs |

**Source & hosting.** Each area co-locates `src/` and committed `dist/`, so the tree runs
and hosts as-is — no build step required. Every host page loads the platform as ONE
committed bundle (`bundles/declare-boot.js`); the curated apps ship precompiled program
artifacts the page loads into it, and everything else compiles in the browser, cached, with
the in-browser compiler (`bundles/declare-compiler.js`) fetched lazily, only when something
compiles. The deployed source is the single source of truth — the artifacts are regenerated
from it by `derive`, and the push gate refuses a stale one. A standalone deploy of one app is
a different thing: `declarec` (below) — and that is what the wire figure measures.
Directory URLs (`…/apps/calendar/`) work on any static host that serves a directory's
`index.html`: each program directory carries a generated cold-start stub
(`tools/internal/bake-app-stubs.mjs`, regenerated by `npm run build -- --publish`, kept fresh
by `test/serve-parity.test.mjs`) that answers the one request no host machinery can —
a first visit before the service worker exists. The dev server shadows these files
(its directory-program rule answers first), and the installed SW supersedes them, so
they serve exactly one navigation per visitor: the cold one.

**Conventions** (for contributors):
- **Format** every `.declare` to the house style — `npx declare-format --write`. The style
  is [docs/guide/29-formatting.md](docs/guide/29-formatting.md); the tool is
  [docs/operational/format.md](docs/operational/format.md).
- **Never rebuild the platform bundles by hand**: `npm run build -- --publish` rebuilds a stale
  one before stamping the build id, and the dev server rebuilds on demand
  (`tools/internal/bundle-freshness.mjs`).

## Lineage

Declare is the **heir to OpenLaszlo** — a declarative, reactive UI language that ran at
scale two decades ago — but it is not a port. It's a ground-up redesign: statically typed,
rebuilt for today's web, and shaped from the start with LLMs in mind. The core model is
proven; what's new is the design and the timing — a language built to be *read*, arriving
as the reader becomes, increasingly, a machine.

## License

MIT — see [LICENSE](LICENSE). Copyright © 2026 David Temkin. The one notice at the
root covers the whole tree (code, library, apps, documentation); files carry no
per-file headers by design — the sources are the showcase. The distribution bundles
one third-party component — the TypeScript compiler (Apache-2.0), for in-browser
typechecking — attributed in [THIRD-PARTY-NOTICES.md](docs/legal/THIRD-PARTY-NOTICES.md).
