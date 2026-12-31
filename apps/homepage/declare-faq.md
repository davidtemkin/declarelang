# Declare: Frequently Asked Questions

## The basics

### What is Declare?

Declare is a programming language for user interfaces — a domain-specific language, the way SQL is a domain-specific language for querying data. You describe an interface as a tree of views with attributes; any attribute can be a live expression, and when the things it reads change, everything that depends on it updates. All real logic is ordinary TypeScript. Programs compile in the browser or ahead of time, and one program renders to the DOM, directly to pixels on a canvas, or in a native Mac app, and, experimentally, with WebGPU.

### Why should I use it?

Because much of what makes UI code hard is plumbing rather than your application. In Declare there is no render lifecycle to manage, no state synchronization to orchestrate, no CSS cascade to fight, no build pipeline to configure. An application is a readable tree of declarations: the flagship calendar — four views, continuous zoom, drag-to-reschedule — is about <!--stat:calendar.codeAbout-->600<!--/stat--> lines of code you can read end to end. Given the same brief, an agent's Declare app came out at <!--stat:venue.codeRatioWord-->half<!--/stat--> the code of its React app. And Declare is built for the era when much code is written by machines: the language is small enough to hand a model in its entirety, and strict enough to verify what comes back.

### What kinds of applications is it designed to build?

Declare is at its best where an interface has to be designed, not just assembled: custom, fluid experiences of the kind you find in the best native apps — calendars, editors, dashboards, product sites — where views become one another and motion carries meaning. Everyday apps come with it: forms, lists, settings screens and admin tools are what the library's controls are for, and content-heavy apps work well (Markdown rendering is built in). Everything on this site is a Declare program: the homepage, the documentation, the calendar, the desktop.

### Does an AI make the design decisions?

An AI can produce a standard-looking app easily, and in Declare it can produce one verifiably. A custom experience is a set of decisions — how it should look, how it should move, what should happen when — and those come from human judgment and direction. What Declare changes is how directly those decisions can be expressed in code: layout, motion, states and theming are the language itself, so what you meant stays legible in the code, and the AI that writes it, the compiler that checks it and the colleague who reads it later are all looking at the same design.

### Could Declare's desktop example be built in other toolkits?

Yes, with effort. Windows that drag, resize and layer; minimizing into live thumbnails; a magnifying dock; menus that follow focus; other programs running inside windows. In a mainstream web stack each of those is usually its own library or its own project, and keeping them coherent (focus, stacking, hit-testing, animation that can be interrupted) is where the effort goes. In Declare they are the language and its library, and the [desktop](https://github.com/davidtemkin/declarelang/blob/main/apps/desktop/desktop.declare) is one program of <!--stat:desktop.code-->1,838<!--/stat--> lines of code. That is why it makes a good stress test for any UI toolkit.

### What specific features make it well-suited to continuous, dynamic user experiences?

Time and change are intrinsic to the language:

- **Constraints** — any attribute can be a `{ }` expression; the compiler works out what it depends on, and it stays current. No re-render ceremony, no manual subscriptions.
- **Animation as declaration** — springs and animators are attributes; states are named bundles of overrides you can be *in* or *not in*.
- **Layout as an attribute** — how a view arranges its children is a value you set, not a system you fight. And layouts are written in Declare too: a class with one method, place(), so a layout of your own is no harder to make than to use.
- **Controls you can write** — the library's buttons, sliders and menus are ordinary Declare classes. Extend `Control` and yours takes clicks, taps, focus and keys exactly as theirs do, so there is no cliff between using a component and building one.
- **Drawing and effects in the same tree** — `draw()`, clipping to any shape, filters and backdrop blur are attributes of a view, alongside its layout and motion, not a separate canvas or effects layer.
- **Performance from the model** — because the compiler knows every dependency in advance, the reactive core runs as a small C kernel: WebAssembly in the browser, native on the Mac. A change costs what it touches: only the values that read what changed are worked out again.
- **Data binding** — UI replicates over data with a cursor (`datapath`), and two-way binding connects editable fields to the data they edit.
- **One input model** — pointer and keyboard events are routed identically on every renderer, with a built-in keyboard focus system.

### How is Declare different from current languages and frameworks?

It's a language, not a framework inside JavaScript. In React and its relatives, the UI is a function you re-run: the framework diffs the output and patches the page, and you manage the machinery (hooks, memoization, effects) that keeps re-running affordable. In Declare, the UI is a *standing structure*: when a value changes, only what reads it is recomputed, and there is no render step to repeat. There is also no HTML/CSS/JS trinity: structure, style, and behavior are one tree in one language. Its nearest relatives are declarative-tree systems like SwiftUI and QML, but Declare is web-native, compiled, renderer-independent, and uses TypeScript — not a new scripting dialect — for logic.

## How it works

### What does the compiler do, and what are the benefits of Declare being a compiled language?

The compiler parses the declarations, statically extracts every constraint's dependencies, type-checks every `{ }` body as real TypeScript against every class's typed API, resolves the components you use (the standard library auto-includes by name), and emits a self-contained program. The benefits: errors surface before the program runs, with messages that name the fix; reactivity is *derived by the compiler*, not guessed at runtime, so behavior is predictable and analyzable by tools; production output is small; and programs are data; the same compiler powers the documentation system, static extraction for crawlers, and live editing. The compiler itself runs in Node or in the browser.

### What is the relationship of Declare's declarative elements to TypeScript?

The `[ ]` structure is Declare; everything inside `{ }` — expressions, event handlers, methods — is ordinary TypeScript, type-checked with full knowledge of every class's attributes. There is no new expression language to learn. The declarative layer contributes structure and reactivity; TypeScript contributes logic, and everything you (or your model) already know about it carries over.

### How do encapsulation and composition work in Declare?

A reusable view is a class: `class PriceTag [ … ]`. Its attributes are its public interface, and it reports back by calling a method the place that uses it supplies. Composition is just nesting: your classes are used exactly like built-ins, including replication over data.

### Can I use CSS to style a Declare app?

No. Styling is part of the language itself: paint attributes on views (`fill`, `cornerRadius`, `stroke`, `shadow`, text styles), and themes, which restyle a whole app or a part of it from one place, dark mode and touch sizes included. Your CSS *knowledge* transfers — colors (named or hex), font stacks, shadows all read the same — but there is no cascade, no specificity, no selector debugging. This is also what makes renderer independence possible: the canvas renderer couldn't consult a stylesheet the browser owns.

### Can I intermix React and Declare code?

Side by side, yes; interleaved, no. A Declare app embeds in any page — including a React page. And inside a Declare program, the `DOMIsland` view hosts foreign content — a video player, a code editor, a React widget — in a box the Declare tree sizes and positions. What you can't do is put a React component *inside* the Declare tree as if it were a Declare view, or vice versa. The boundary is always an island, which is what keeps both sides comprehensible.

### How do I deep-link into an app? Is there a router?

No router is needed: the URL is just an attribute. Read `app.location.address` and it follows the address bar. Assigning it navigates, Back restores it, and a deep link is simply its starting value; the rest of the app derives from it like any other value. In the docs on this site, `#guide/14-data` opens that chapter directly. Deep-linked pages are crawlable too.

### How does SEO work without server-side rendering?

At build time, the compiler runs the app headlessly and bakes its content into the page as plain HTML: real headings, paragraphs and links. Crawlers and AI readers get that; people get the live app. No server needed: this site runs on GitHub Pages.

### What benefits does in-browser compilation bring? Can I ship a Declare site without the compiler?

Because the compiler runs in the page, the page can edit and re-run itself: every sample on this site is live-editable — change the source and the app re-renders as you type. It restores view-source culture: "View and edit source" on any app here opens the viewer — a highlighted reader, the verbatim source, and a live-edit tab (`?viewer=edit` on the program's URL). And it means development needs no build step — the dev server and the browser use the *same* compiler with byte-identical output. For production you don't ship the compiler: the `declarec` build precompiles everything into a small artifact, no compiler aboard.

### What does Declare's renderer-independence bring to the table?

One program renders through managed DOM elements, directly to a single canvas, or in a native Mac application; an experimental renderer draws with WebGPU from a worker — same tree, same layout, same input handling, held to each other by a conformance suite (append `?render=canvas` to any app URL to see it, or `?render=gpu` in a browser with WebGPU). What this buys: the language owns its semantics, so no DOM assumptions leak into your program; the canvas path suits environments where a DOM isn't available or isn't fast enough; and future renderers can be added without rewriting applications. Programs also run headlessly — no screen, no renderer at all — which is what powers static extraction and testing.

### Does Declare run natively on the Mac?

Yes. `declarec app.declare --platform=mac` builds a program as its own Mac app, with your name and icon and no browser inside it. It needs macOS 14 or later. What a dataset keeps on the device is kept with the app's own data. The guide's Packaging chapter has the rest.

## Performance

### What should I expect in terms of performance — download size and interactive responsiveness?

Concretely, measured from the deployed production artifacts:

- **Wire size**: the entire Declare calendar — application *and* runtime — ships at about <!--stat:calendar.wireKB-->228<!--/stat--> KB gzipped (the homepage reports the live figure, measured from the deployed production artifacts on every commit, which is why it can vary by a kilobyte).
- **Source size**: the tracker — a million issues, search as you type, editing in place with undo — is <!--stat:tracker.total-->1,571<!--/stat--> lines: <!--stat:tracker.code-->1,020<!--/stat--> of code and <!--stat:tracker.comment-->265<!--/stat--> of comments, and no dependencies. It ships at <!--stat:tracker.wireKB-->252<!--/stat--> KB gzipped before its data, which a `DataSource` fetches at run time.
- **Responsiveness**: when you drag an event, the constraint graph updates exactly what changed and paints, with no virtual-DOM pass between your gesture and the pixels. Animations ride compositor-native paths (CSS transforms and painted properties on the DOM renderer; direct paint on canvas), so they run at the display's full rate: 120 fps on a ProMotion screen.
- **Finding what's slow**: the profiler (`declare-profile`, or the Inspector while you use the app) says which of *your* rules ran, how often and for how long, what each class cost to build, what drawings cost the GPU, and how long each frame took to reach the screen — in the program's own terms, its classes, attributes and source lines, never the runtime's internals. It runs in the browser or the Mac host.
- **Startup**: precompiled production builds start immediately. The live-compile pages (the editable samples) pay a one-time compiler download on a cold visit; subsequent visits start in around a tenth of a second.

Live numbers are on the homepage, measured from the deployed artifacts themselves.

## Declare and LLMs

### What benefits does Declare bring for LLM coding, where a human may never read or write the code?

When machines write the code, the properties that matter change. Familiarity matters less; *verifiability* matters more. Declare's bet: give the model a small, closed, regular language, and give the toolchain the strictness to catch what the model gets wrong. Every compile type-checks every expression: a hallucinated attribute or misused API is an error with a message that names the fix, so the model's write-check-revise loop converges fast. And because an entire application is a few hundred lines of declarations, what the model produced can actually be audited — by a person or by another model. The calendar on this site reports its own number: zero lines written by hand.

### The calendar says "0 lines typed by hand." What did that actually involve?

Human-designed and directed, built with AI. The calendar was built by describing what was wanted and letting an LLM write the Declare — every line — with the compiler in the loop: each attempt was compiled and type-checked, the diagnostics steered the next revision, and the running app was the judge. The human work was product design work — deciding what the calendar should be, reviewing behavior, and pushing back — not typing code. That's the workflow the language is designed around: the human owns intent, the model writes (or revises) the code, and the toolchain checks the result.

### How can Declare, with no training data to speak of, be useful to an LLM — or compete with billions of lines of training corpus?

Two ways. First, the language is small enough that its *entire definition* fits in a model's context window — one file, [docs/declare.md](https://github.com/davidtemkin/declarelang/blob/main/docs/declare.md), about <!--stat:spec.tokens-->21,000<!--/stat--> tokens: a small fraction of a modern context window. A model doesn't need to have trained on a language it can hold the complete spec of while writing; recent research (cited in the essay on this site) shows models write never-before-seen languages competently from a spec in context. Second, most of what an LLM writes in a Declare program *is* covered by billions of lines of training data: the logic is ordinary TypeScript. Only the small declarative shell is new, and it's regular enough to learn from the spec. For agent workflows, the repository ships the same knowledge as an installable agent skill ([skill/](https://github.com/davidtemkin/declarelang/tree/main/skill) — auto-discovered by Claude Code, usable as plain instructions by any coding agent).

### What does Declare do to optimize for reliability and correctness of LLM-generated code?

- **Steered toward idiomatic code** — the Declare skill and documentation don't just teach the syntax; they steer the model to use the language's own constructs (constraints, states, layouts, data binding) rather than carrying over habits from other frameworks, so what it writes is shorter, clearer and easier to check.
- **Mandatory type-checking** — every `{ }` body, every compile, no opt-out; the checker is held to zero false positives across the repository's own corpus (every app, library class, and documentation example it ships), so an error always means something is actually wrong.
- **Diagnostics that name the fix** — messages are written to steer the *next* attempt, and say what to use when the name is from another framework, such as a CSS property.
- **No magic** — Declare consistently chooses predictability over cleverness: dependencies are extracted statically, events don't bubble, there's one way to say most things. Code that looks right *is* right more often, and when it isn't, the compiler says so.
- **Verification tooling** — a `verify` command compiles, type-checks, boots the program in a real browser at laptop and phone sizes, and drives it with real input, so an agent can prove its output works before handing it back.

### Does it work? What's the evidence?

Starting cold from the repository, agents have built complete apps and passed hidden acceptance checks they never saw:

- **A ticket-buying app** — a drawn seat map, seats selling live while you choose, sign-in and checkout. Claude Code built it in Declare and, separately, in React. Both finished passing all <!--stat:venue.checks-->11<!--/stat--> checks. The Declare app was <!--stat:venue.declare.code-->1,279<!--/stat--> lines of code, the React app <!--stat:venue.react.code-->2,666<!--/stat-->; the first Declare build that ran passed <!--stat:venue.declare.firstBoot-->11<!--/stat-->, <!--stat:venue.declare.firstBootMin-->12.5<!--/stat--> minutes in, where the first React build passed <!--stat:venue.react.firstBoot-->6<!--/stat-->.
- **A slide editor** with a service behind it: <!--stat:presentify.delivered-->19 of 19<!--/stat--> checks as delivered.
- **The same ticket-buying app, built by OpenAI's Codex** from the same cold download.

They are single runs, not yet a benchmark, and [every one is published in full](https://github.com/davidtemkin/declarelang/tree/main/evals/reports), the agent's own account included.

### What has been done during Declare's development to optimize for LLM usage? What methodology ensures it works?

Agents are given a brief for a complete app and the repository, cold, and build it start to finish. Hidden acceptance checks they never see then drive the result through its controls' accessible names, both as delivered and at the first build that ran. The same brief goes to React, and to more than one vendor's model, and each run is published in full with the agent's own account of it, word for word. Failures feed back into the language, the diagnostics, and the documentation; several language changes exist specifically because evals showed models tripping. The documentation is written to double as training material: plain declarative prose, and every code fence in the teaching docs is compiled by the test suite, so nothing a model reads is stale or wrong.

## Background and practicalities

### Where does Declare come from?

Declare is a from-the-ground-up modern successor to OpenLaszlo, the open-source rich-internet-application platform first released in 2002. OpenLaszlo had the core ideas remarkably early: interfaces declared as trees, attributes connected by live constraints, declarative data binding, compiled applications running in the browser — a decade before today's declarative frameworks. Declare keeps those convictions — the declarative tree, constraint-based reactivity, a real compiler — while rebuilding everything else: a compact syntax in place of XML, TypeScript for logic, DOM and canvas renderers, in-browser compilation, and a design meant from day one to be written with an AI.

### Who was crazy enough to do this?

David Temkin, who co-founded Laszlo Systems and led the team behind OpenLaszlo. He writes about [what led from one to the other](#story) at the end of the "Why Declare" essay.

### Can I try it without installing anything?

Yes. Every sample on this site is live-editable in your browser — open one, change the source, and watch it re-render. The whole-page editor will even let you edit the homepage you're standing on. Nothing to install; the compiler is already in the page.

### What do I need to do to get set up for development? What are the prerequisites?

Node.js and git. Then:

<!-- generated:setup-commands-bare -->
```
git clone --depth 1 https://github.com/davidtemkin/declarelang.git && cd declarelang
npm install
npm start
```
<!-- /generated:setup-commands-bare -->

That starts the dev server; write a program to `my-apps/hello.declare` and browse to its URL — on the dev server, the program's URL is the app's address. The repository ships prebuilt, so there's no build step before first run. (On a plain static host, the entry point is a page — `index.html`, or a production build's — rather than the bare `.declare` file; the site's service worker upgrades program URLs after a first visit.)

### Can I use Declare inside my own project? Is there an npm package?

Yes. Declare installs into your project as an ordinary dependency, fetched from GitHub rather than the npm registry: `npm install github:davidtemkin/declarelang` (with pnpm, approve esbuild's install script when it asks). Your app lives in your own repository, next to the back end it talks to. The dev server serves your project at `/` and the platform at `/declare/`, `declarec` builds it, and the version is pinned in your lockfile, so you upgrade when you choose. [Embedding Declare in a project](https://github.com/davidtemkin/declarelang/blob/main/docs/operational/embedding.md) has the whole setup. What you *ship* is fully standalone: a production build is a small set of static files you can host anywhere, with no trace of the toolchain. Cloning the repository, as above, is still the quickest way to try it, with your first programs in `my-apps/`.

### Is there editor support — syntax highlighting, autocomplete, a VS Code extension?

Not yet as a standalone extension. The first-class editing surface today is the toolchain's own: every program URL opens a highlighted reader and a live editor in the browser, and the compiler — with its mandatory type-checking and fix-naming diagnostics — is the authority an editor plugin would defer to anyway. The language's surface is small enough that most editors' TypeScript support already helps inside `{ }` bodies. A dedicated editor extension is an obvious gap.

### Can I save or share something I've edited in the browser?

Your live edits belong to the session; copy the source out to keep it (it's one file). There's no playground permalink service yet: this site runs on a static host with no server to store shared snippets. The durable path is the ordinary one — save the `.declare` file, serve it from the dev server or any static host, and the program's URL is shareable from there.

### How do I test a Declare app?

With `verify`, which climbs six rungs, cheapest first, and stops at the first failure. The first three read the program: structure, names, types. The fourth boots it in Chrome, at a laptop's size and a phone's, and notes what it can see wrong in the layout — a control clipped out of reach, a child spilling out of its box, text running past its edge, a phone target smaller than 44 × 44. The fifth drives the app with real input from a script and checks what happens; the sixth compares screenshots against baselines. It suits CI and an agent's loop alike. Because programs settle deterministically, you can also drive one headlessly and assert on the resulting tree — that's how Declare's own test suite works. And a Declare app is a web page, so standard end-to-end tooling (Playwright, Puppeteer) applies unchanged. The platform itself is held to a stricter bar: a conformance suite holds the DOM and canvas renderers to the same answers on every change, and the Mac app and the experimental GPU renderer before a release.

### Is Declare accessible?

Yes. The library's controls tell a screen reader what they are, what they are called and what state they are in, and keep it current; dialogs, sheets and menus hold and return the focus as their kind should; text fields are native, and say what they hold so autofill works. A control you draw yourself is given a role, and the compiler holds it to that role, as it does the library's. This is on the DOM renderer, the default, and in the Mac app, where VoiceOver reads the same roles, names and states. The canvas renderer and the experimental GPU renderer do not yet carry it. The guide's Accessibility chapter has the detail.

### What do I need to learn in order to use it, with or without an LLM?

The shape of the language: `[ ]` declares structure, `{ }` holds TypeScript, attributes can be constraints, events get handlers. Then about twenty built-in classes and a standard library of controls. Start with [Declare in 10 minutes](https://davidtemkin.github.io/declarelang/apps/model-tour/), a twelve-screen tour of the model. Then the guide, in [the docs](https://davidtemkin.github.io/declarelang/apps/docs/), walks you through building real apps; if you know TypeScript, you'll be productive in an afternoon. The entire language reference is one readable file. Working with an LLM, you hand it that file (or install the packaged agent skill) and describe what you want — either way, the compiler's diagnostics say what to fix.

### How do I get data into an app?

Declaratively, like everything else. A `Dataset` holds inline or computed data; a `DataSource` fetches JSON. UI binds to data with a cursor — set `datapath` on a view and its descendants read relative to it; bind it to an array and the view replicates per element. Two-way binding connects a text field to the data it edits. When data changes, everything bound to it updates — the same reactivity as the rest of the language.

Large collections virtualize on one word. `virtualize = true` on a replicated node builds only the rows near the viewport and leaves the rest logical — same records, same paths, same behavior, reconstructed indistinguishably as you scroll. There is nothing else to write: no row heights, no scroll wiring, no windowing library. It is a boolean and it is **off by default**, so that full replication keeps browser find-in-page working over every record — and like any other boolean it takes a `{ }` constraint, engaging and disengaging as the answer changes. The tracker on this site is a million issues on that one word.

### How mature is Declare? Should I build on it today?

Declare is young and moving quickly. The language surface is deliberately small and increasingly settled; the toolchain — compiler, type-checker, dev server, production builds, docs, evals — is real and tested (this entire site ships on it). Expect evolution, and expect the repository to be the source of truth. If you're evaluating it for production, try it on something real but bounded, and [open an issue on GitHub](https://github.com/davidtemkin/declarelang/issues) with what you find; at this stage, that conversation shapes the language.

### What browsers and devices does it support?

Modern browsers. Input is a unified pointer model, so touch works alongside mouse and keyboard; layouts are constraint-driven, so apps adapt to the window they're given. The DOM renderer produces real elements — native text selection, native form fields, built-in keyboard focus and tab navigation. Outside the browser, a program can be built as a native Mac app, for macOS 14 or later.

### What license is Declare offered under?

MIT. The complete source — compiler, runtime, standard library, documentation, and this site — is at [github.com/davidtemkin/declarelang](https://github.com/davidtemkin/declarelang).
