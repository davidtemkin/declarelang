<!-- nav: Embedding -->
<!-- part: Where it runs -->

# Embedding

Real work has borders: a product page that wants one live Declare widget in the middle of
ordinary HTML; a Declare app that needs web content inside it — a video player, a map,
your existing React widget; an app that wants a *whole other Declare app*
running inside it. Three directions, one principle each time: **the boundary
is a box**. Declare sizes and positions the box like any view; whatever is
inside keeps its own model, and neither side reaches across.

A box whose inside belongs to someone else is an **island**. There are two kinds:
[`DOMIsland`](declare-docs:DOMIsland) holds web content, and
[`AppIsland`](declare-docs:AppIsland) holds another Declare program. Both cross the
same boundary ([`Island`](declare-docs:Island)): values offered down, values exposed
up, and messages both ways.

One boundary this chapter does *not* own: bringing foreign **code** into a
program, rather than a foreign **rendering** into a box. A JS/TS library —
date math, a physics engine, a parser — enters through `script { }` and its
`import`, or `script [ "file.ts" ]` ([Program structure](declare-docs:guide:structure@what-script-is-for)):
it computes for the program, opaquely, and renders nothing. Reach for an
island or a hosted box only when the foreign thing *draws*; reach for script
when it *computes*.

## The one boundary rule

Each direction draws the border in the same place: **a box, owned by the
outside; a world, owned by the inside**. A page gives Declare a sized div
and keeps the rest; Declare gives a page a sized island and keeps the rest;
an app gives another app its box and neither reads the other's tree.

What crosses the border is **named**, and each name says its direction. Nothing crosses
that neither side named, and no value has two owners. There are two kinds of crossing,
and the difference between them is the load-bearing distinction of this chapter:

- **Values** — the host *provides* a name down, the tenant *exposes* a name up. A value is
  continuous: meaningful whenever read, re-derived on the other side when it changes, and
  owned by exactly one side — the tenant cannot write what the host provides, and the host
  cannot write what the tenant exposes.
- **Verbs** — a *post*, in either direction, is consumed once, ordered, and never
  re-readable: "do this", never "this is so".

Only data crosses: numbers, strings, booleans, arrays, plain objects. A view is an
identity in one program's graph and cannot cross.

When you find yourself wanting to reach across a boundary — a constraint on the tenant's
internals, a DOM query into an island — the design is telling you the boundary is in the
wrong place: name the value, send the command as a post, or move the border. The rest of
this chapter is the three directions, each drawing its border this way.

## A Declare app inside your page

A page embeds a Declare app by giving it a **sized element marked as the
host**. The marker is `data-declare-embed`, and it is the whole contract: with
it, the app fills the *element* (not the window), reads its pointer relative
to that box, and leaves the page's background, scroll, and title alone —
exactly how an island behaves inside a Declare app.

```html
<h1>Our product page</h1>
<p>Ordinary content above the app.</p>

<div id="host" data-declare-embed
     style="width: 420px; height: 240px"></div>

<p>Ordinary content below the app.</p>

<script type="module">
  import boot from "/declare/bundles/declare-boot.js";
  boot({ main: "/widgets/configurator.declare" });
</script>
```

The app compiles in the browser (or boots from a prewarmed artifact — the
same ladder as any Declare page), and the page around it is none of its
business: resize the div and the app tracks it reactively through
[`app.hostWidth`](declare-docs:App.hostWidth)/[`app.hostHeight`](declare-docs:App.hostHeight), like any host. Without the marker, the same
boot treats the page as its own — sizing to the window and painting the page
background — which is what a dedicated app page wants.

**Several apps, one page.** Pass each boot its element and the page hosts as
many as it likes — each in its own marked box, each with its own input and
its own folder (each app's paths, data included, resolve in the folder of its own program),
none with any page-scoped wiring:

```html
<div id="a" data-declare-embed style="width: 390px; height: 700px"></div>
<div id="b" data-declare-embed style="width: 390px; height: 700px"></div>

<script type="module">
  import boot from "/declare/bundles/declare-boot.js";
  const birds = await boot({ main: "/apps/birds/birds.declare", host: document.getElementById("a"),
    provides: { dark: true } });                           // read in the app with app.hostProvided("dark", false)
  await boot({ main: "/apps/weather/weather.declare", host: document.getElementById("b") });
</script>
```

The tenancy contract is structural: an embedded app's [`appName`](declare-docs:App.appName) never retitles the page,
its [`location`](declare-docs:App.location) moves neither the URL nor the page's history, and an untouched
page books **zero animation frames** — the host is notified when an app
writes; nothing polls.

**The page is the topmost host.** [`boot()`](declare-docs:boot) resolves to a
[`Tenant`](declare-docs:Tenant) — the page's handle on the app — and the host element carries
it too (`el.__declareTenant`). The page crosses the border with it exactly as an island does:

- **values in** — `boot({ provides: {…} })`, JSON on the element
  (`<div data-declare-embed data-declare-provide='{"dark":true}'>`), or
  `tenant.provide(name, value)` any time later; the app reads them with the same
  `hostProvided` a tenant uses (below), everything reading one re-derives, and `undefined`
  withdraws it. The page-visibility fact ([`app.pageVisible`](declare-docs:App.pageVisible)) arrives on its own;
- **values out** — `tenant.exposed(name, default)` reads one the App lists in
  [`exposes`](declare-docs:App.exposes), and [`observe`](declare-docs:observe)`(() => tenant.exposed("total", 0), v => …)`
  (one of the bundle's exports) runs your callback once per settle in which it changed;
- **how it is doing** — [`runtimeMetrics`](declare-docs:runtimeMetrics)`()`, the bundle's third export, returns the report
  the app could read from `RuntimeMetrics.report()` — memory, growth, frames, input, failures
  ([Measuring a running program](declare-docs:guide:run-and-check@measuring-a-running-program)) — for your own monitoring;
  `null` in a production build of a program that does not name `RuntimeMetrics`;
- **messages both ways** — `boot({ onPost: ({ topic, payload }) => … })` hears the app's
  [`postToHost`](declare-docs:App.method.postToHost), and `tenant.post(topic, payload)` arrives as its
  [`onHostMessage`](declare-docs:App.event.hostMessage);
- **navigation** — [`boot({ onNavigate })`](declare-docs:boot.onNavigate), as in `boot({ onNavigate: ({ to, newWindow }) => router.push(to) })`, carries
  out every link the app follows out and every window it opens, synchronously inside the
  click (so it may open a window itself); without it, the browser does.

`tenant.app` is the App itself, for reading and writing its attributes directly.

**A page with a strict Content-Security-Policy.** Two things a Declare app does
fall under a policy that forbids `eval`. Compiling in the browser turns the program's
`{ }` bodies into functions; a production build (`declarec`) ships them already compiled,
so it needs no allowance for that. And the reactive kernel is WebAssembly by default,
which a policy admits with `'wasm-unsafe-eval'` in `script-src` — an allowance for
WebAssembly alone, not for JavaScript `eval`. When the policy is yours, add it; when you
are embedding into a page whose policy you do not control, build with `--kernel=js` and
the app carries a JavaScript kernel instead, a little slower on the heaviest updates
([Packaging and shipping](declare-docs:guide:packaging)).

For where the `/declare/` platform files come from in your project — the
mounts, the dev server, production builds — see
[Embedding Declare in a project](declare-docs:operational:embedding); that
page is the project-level half of this story.

## Web content inside a Declare app

Some things are already built for the web: a map widget, a video player, a code
editor, a chart library, a page from another site. [`DOMIsland`](declare-docs:DOMIsland)
brings one into your program. On the outside it is a view like any other: it has a
box, sits in a layout, and moves, resizes and hides with constraints and springs. Its
inside is web content that Declare does not draw or know about. Your program owns the
box; the content owns what is in it.

[`source`](declare-docs:DOMIsland.source) names the content. It can be a page:

```declare-fragment
App [ fill = #F4F5F7,
    help: DOMIsland [ x = 20, y = 20, width = 480, height = 320,
        source = "https://example.com/help.html" ]
    ]
```

or a JavaScript module and the function in it that builds the content, after `#`:

```declare-fragment
App [ fill = #F4F5F7,
    player: DOMIsland [ x = 20, y = 20, width = 480, height = 320,
        source = "player.js#mountPlayer" ]
    ]
```

```js
// player.js, beside the program
export function mountPlayer(box) {
  const video = document.createElement("video");
  video.src = "intro.mp4";
  video.style.cssText = "width: 100%; height: 100%";
  box.append(video);
}
```

A relative `source` is a path in the app's folder, as an image's is. The function is
called once, with the island's **box**: an empty element the size of the island, which
follows the island wherever it goes — fill it, and size what you put there to it. If
the function returns a function, that one is called when the content goes away,
because `source` changed or the island closed. Change `source` and the island shows the
new content.

### Values in, values out

The island is a boundary, and only plain data crosses it, each value in one direction:
the island lists names in `provides` and the content can read and watch them; the
content exposes values and the program reads them with `island.exposed(name, default)`;
and one-off messages go both ways (`island.post(topic, payload)` down, `onPost` up).

```declare-fragment
App [
    volume: number = 0.8,
    player: DOMIsland [ width = 480, height = 320, source = "player.js#mountPlayer",
        provides = ["volume"],
        volume: number = { app.volume },
        onPost(m: IslandMessage) { if (m.topic == "ended") app.next() }
        ],
    Text [ text = { "at " + String(app.player.exposed("time", 0)) + "s" } ]
    ]
```

```js
export function mountPlayer(box, island) {
  const video = document.createElement("video");
  box.append(video);
  island.watchProvided("volume", (v) => { video.volume = v; });
  video.ontimeupdate = () => island.expose("time", Math.round(video.currentTime));
  video.onended = () => island.post("ended");
}
```

The second argument, `island`, is the content's side of the boundary, and the only
thing it may reach. A page named by `source` is shown as it is; content that talks to
the program is a module — one that frames a page, if a page is what it shows.

### When a page embeds your program

A program can itself run inside a web page ([A Declare app inside your page](declare-docs:guide:embedding@a-declare-app-inside-your-page),
above), and that page can fill an island instead of the island naming its content.
Give the island a [`slot`](declare-docs:DOMIsland.slot) and no `source`; the page
finds the box by its slot and fills it:

```declare
App [ fill = #F4F5F7,
    player: DOMIsland [ x = 20, y = 20, slot = "player",
        width = { parent.width - 40 }, height = { parent.height - 40 },
        fill = #10131A, cornerRadius = 10 ]
    ]
```

```html
<script type="module">
  import boot from "/declare/bundles/declare-boot.js";
  const app = await boot({ main: "/media/media.declare" });
  const box = document.querySelector('[data-declare-slot="player"]');
  box.append(myVideoElement);           // yours: video, map, React root…
</script>
```

An island with a slot and no `source` shows only what the page puts there, so it stays empty wherever
no page embeds the program — as the box above does, here, where nothing fills it.

**The handle, whoever fills the box.** The content's side of the boundary is an
[`IslandHandle`](declare-docs:IslandHandle) — a module's second argument, and, for a
page filling a slot, `box.__declareIsland` — whose verbs keep the island's own names
(`post`, `onPost`):

```js
const h = box.__declareIsland;         // or the module's second argument
h.provides();                          // ["volume"] — what the host provides here
h.hostProvided("volume");              // read it now
h.watchProvided("volume", v => audio.volume = v);   // now, then on every change
h.expose("pos", 12.5);                 // up — the host reads exposed("pos", 0)
h.post("clicked", id);                 // → the island's onPost
h.onPost(m => { … });                  // ← the island's post()
```

Three handles are sanctioned, and only three: `el.__declareTenant` (the page's handle
on the app it booted into this element, which `boot()` also returns), `el.__declareIsland` (the foreign
tenant's handle, above), and `__childApp` on an island's element — or, on
canvas and the Mac host, its view — (the Declare tenant an island mounted). Everything else a
backend or host plants is internal and may vanish without notice. None of
them is a global: a page's own scripts share no names with Declare.

## A Declare app inside a Declare app

[`AppIsland`](declare-docs:AppIsland) is the other kind of island: its tenant is a
**whole Declare program**, named by its path, with its own reactive graph, input
router, and stage — sized to the box like any view.

```declare-fragment
App [ fill = #F4F5F7,
    embed: AppIsland [ x = 20, y = 20,
        width = { parent.width - 40 }, height = { parent.height - 40 },
        program = "../homepage/demos/derived" ]
    ]
```

That is a real, second application running above — its own `app`, its own
state, its own settle loop — not a copy of this one's. [`program`](declare-docs:AppIsland.program) is the
program's path without its `.declare`, written like any path in a program: relative to
the app's folder — so `"../calendar/calendar"` reaches a calendar app from
an app beside it, with no copy, and `"player"` is `player.declare` in your own folder.
`""` detaches the island. Input stays honest at the seam, too: a
click inside the tenant belongs to the tenant, while the host hears only *a
press on the island* — which is how a window raises itself when you
click into the app it hosts. On the canvas renderer the tenant mounts by
**surface composition** — its tree becomes a subtree of the sealed surface,
no DOM anywhere — which is also exactly how the native Mac host mounts one.

This is not a corner feature: this documentation's own runnable examples are all
`AppIsland` — the page you are reading is an app hosting apps.

The boundary is transparent where a person would expect it to be. Tab walks
into the tenant at its first stop and out after its last. The tenant's menus,
popovers and dialogs open in the nearest overlay layer above the island — the
window it runs in, in a desktop — so they hang past the island's box and turn
and scale with it ([Menus, dialogs and overlays](declare-docs:guide:overlays@overlays-that-belong-to-a-window));
`containOverlays = true` keeps them inside the box. And a key the tenant has
no shortcut for reaches the host's: a program in a desktop window answers ⌘N
with the desktop's New ([Pointer and keyboard](declare-docs:guide:pointer-and-keyboard@keyboard-shortcuts)).

When you ship a build (`declarec`), the tenants ship with it: every island whose
`program` is a literal is compiled ahead and written beside the app, loaded the
moment the island first names it — no compiler on the page. An island whose
`program` is computed (`program = { app.current }`) can't be read by a build, so
the program says what it may be, in its `ship` block:

```declare-fragment
ship [ islands = ["player", "queue", "../settings/settings"] ]
```

Names are spelled exactly as `program` spells them. A name the build did not
produce is a reported error at run time, naming the fix — never a blank box.
[Packaging for production](declare-docs:guide:packaging@what-your-program-says-it-needs-ship) has the whole block.

## The boundary: `provides`, `exposes`, and `post`

Here is the boundary rule in code, from both sides of an `AppIsland`.

**Down, from host to tenant.** The island lists the names it offers in
[`provides`](declare-docs:Island.provides), and each resolves *at the island* the way an `@` read does: the
island's own attribute of that name first, then whatever its ancestors
provide. The tenant reads one with `app.hostProvided(name, default)`.

**Up, from tenant to host.** The tenant's App lists the names it offers in
[`exposes`](declare-docs:App.exposes); the host reads one with `island.exposed(name, default)`.

**Verbs.** [`postToHost(topic, payload)`](declare-docs:App.method.postToHost) arrives at the
island's `onPost`; the island's `post(topic, payload)` arrives as the tenant's
[`onHostMessage`](declare-docs:App.event.hostMessage).

```declare-fragment
player: AppIsland [ program = "player",
    provides = ["volume"],
    volume: number = { app.masterVolume },            // offered down: the tenant follows it
    onPost(m: IslandMessage) { app.log(m.topic) }        // the tenant's messages arrive here
    ],
scrubber: View [ x = { app.player.exposed("pos", 0) * trackWidth } ]   // full machinery over what it exposes
```

The tenant's side is plain Declare — a read of what the host provides, and a
list of what it offers back:

```declare-fragment
App [ exposes = ["pos"],
    volume: number = { app.hostProvided("volume", 0) },   // the host's value; 0 when nothing hosts it
    pos: number = 3,                                   // this app writes it; the host reads it
    onHostMessage(m: IslandMessage) { app.pos = app.pos + 1; app.postToHost("ack", m.topic) },
    ]
```

Both reads are reactive — a constraint over one re-derives when the other
side changes it — and both are present from the tenant's first frame. **The
default does real work.** It is what an unhosted run sees (the same program
runs standalone, reading its defaults), and it types the read: a value of
another kind answers the default instead, with a console warning naming it —
two separately compiled programs can't share a static proof, so the check
happens where the value arrives, the way a DataSource checks arriving bytes.
With no default, a read of a value nothing provides is an error that names
it.

**A tenant is written as if it ran alone.** Every path it writes, its data included,
resolves in its own folder — the folder of its own program — whichever program hosts it,
however deep, on the dev server, in a package and in the Mac app. A calendar that reads
its events reads them the same way in a desktop window as on its own page:

```declare-fragment
data: DataSource [ autoFetch = true, url = "data/events.json" ]     // the calendar's own data/events.json
```

So a host cannot hand its tenant one of the host's own paths: `"notes.md"` names one file
in the host's folder and another in the tenant's. When the host gives its tenant a file,
it asks the island for the path as the tenant must write it,
[`islandPath`](declare-docs:AppIsland.method.islandPath):

```declare-fragment
viewer: AppIsland [ program = "../viewer/viewer",
    provides = ["subject"],
    subject: string = { this.islandPath("notes.md") }      // "../desk/notes.md": this app's file, from the viewer's folder
    ]
```

The tenant uses what it is given like any path of its own
(`url = { app.hostProvided("subject", "") }`). The answer is the path from the tenant's
folder to the file; where no folder holds both — the file is on another site, or, in the
Mac app, the tenant is a program inside the application and the file is in a person's own
folder — it is the file's whole address. It is worked out as the program runs and is never
written in source. A package follows the same paths
([Packaging for production](declare-docs:guide:packaging)).

## Tenants requiring navigation

Most hosted programs need none of what follows: a preview or a widget runs in its
box and the host leaves it alone. This section is for a host that runs a program
the person **browses** — a documentation reader, a field guide, a site with pages
— inside a window or a panel of its own. Such a host wants to open the program
at a particular place, to show where it has gone, to decide what happens when one
of its links leads out of it, and to give it back and forward. Neither program
names anything to make this work: the island carries the tenant's **address**
and its **links** on its own.

**Where it is.** [`address`](declare-docs:AppIsland.address) on an `AppIsland` is
its tenant's [`location.address`](declare-docs:Location.address), carried both ways. Set it and
the tenant starts there, as a page starts at its URL's fragment; set it later and
the tenant goes there, through its own `onFollowLink`. When the tenant moves itself, the
island's `address` follows, so the host can show where its tenant is:

```declare-fragment
docs: AppIsland [ program = "../docs/docs",
    onInit() { this.address = "reference/Button" }     // start on that page
    ],
crumb: Text [ text = { app.docs.address } ]            // and say where it is now
```

Assign it from a handler or `onInit`, not with a constraint: the tenant writes it
too, and a constraint would claim a value two sides move.

**Where it wants to go.** A program's [`openURL(to)`](declare-docs:App.method.openURL)
and [`openWindow(to)`](declare-docs:App.method.openWindow) are its links leaving it.
Inside an island they come to the island first, as
[`onNavigate`](declare-docs:AppIsland.event.navigate), and the host decides what a
link means; declaring the handler is the claim, and without one the page navigates.
The tenant writes nothing different — it calls `openURL` as it would running alone.

```declare-fragment
viewer: AppIsland [ program = "../viewer/viewer",
    onNavigate(n: IslandNavigation) {
        if (n.program == "") { app.openURL(n.to); return }   // not a Declare program: the page follows it
        app.side.program = n.program                          // a program: open it beside this one,
        app.side.address = n.address                          // at the place the link names
        }
    ]
```

The [`IslandNavigation`](declare-docs:type:IslandNavigation) arrives worked out:
`n.to` is the address made absolute, `n.program` the Declare program it names (a
directory taken as its same-named program; `""` for anything else), `n.address` the
place after its `#`, and `n.newWindow` whether the tenant asked for a window of its
own.

**Back and forward across a tenant.** The page's Back walks the page, never a
tenant's moves. A host that wants back and forward for its tenant keeps them itself:
the island's `address` reports every move, and setting it steps back. To return the
person to where they were scrolled as well, the island reports
[`departedPlace`](declare-docs:AppIsland.departedPlace) each time the tenant leaves an
address — how far its panes, and the island's own box, were scrolled. Keep it with
the address, and hand it back as [`place`](declare-docs:AppIsland.place) when you
step — the place first, then the address it belongs to. The place lands once the move has settled and the content can hold it, and the
person's first scroll cancels a landing still under way — the same landing as the
page's own Back.

## Loading foreign code at runtime

An island's interior is not Declare's to ship — that is the whole point of the
boundary, and it has a consequence worth stating outright: **a heavy foreign
dependency never has to enter your artifact at all.** Name a small loader module
as the island's `source`, provide what the app knows, and let the loader act on it.

```declare-fragment
signin: DOMIsland [ source = "auth-loader.js#mount", width = 320, height = 420,
    provides = ["wanted"],
    wanted: boolean = { app.destinationOf(app.location.address) == "signin" },
    onPost(m: IslandMessage) { app.signedIn = true }
    ]
```

```js
// auth-loader.js, beside the program
export function mount(box, h) {
  let started = false;
  h.watchProvided("wanted", async (want) => {            // the constraint IS the cue
    if (!want || started) return;
    started = true;
    const sdk = await import("https://cdn.example/auth.js");   // fetched now, not at boot
    sdk.mount(box, { onToken: (t) => h.post("token", t) });
    h.expose("ready", true);
  });
}
```

Nothing in the Declare program names the SDK, so nothing in the build can
bundle it. The app states a **value** — *this screen is showing* — and the
tenant decides what that costs; the answer comes back the same way, as a
value the loader `expose`s (`app.signin.exposed("ready", false)`) or a verb
it `post`s. Use `post()` for the outbound cue instead when it is genuinely an
event rather than a state ("re-authenticate now") — the values-vs-verbs rule
above, applied to loading.

This is the shape to reach for whenever a dependency is large and only some
screens need it. A `script { }` block can also `import()` on demand, which is
simpler when the thing loaded is small and draws nothing — but note which
specifier defers: a **URL** stays external and is genuinely fetched later,
while a **bare** specifier (`import("some-package")`) resolves from
`node_modules` and is bundled whole at build time, deferred in appearance only.

---

**What you can now do:** put a Declare app in any page, host foreign content in a box
Declare sizes, run one Declare program inside another, pass values and messages
across each boundary by name, and follow and steer where a hosted program is — what
its links do, and its back and forward.

[Next: **Packaging for production** →](declare-docs:guide:packaging)
