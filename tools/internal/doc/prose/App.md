The root of every Declare program, and its reactive **environment**. There is exactly
one, at the top of the tree; reach it from any depth with the **`app` noun**
(`app.hostWidth`, `app.scrollY`) rather than a fragile `parent` chain. It extends `View`,
so it is also the outermost box — and it **fills its host by default** (its `width`/`height`
default to `hostWidth`/`hostHeight`), so a plain app is full-window and an aspect-locked
one reads the host extent. Two rules distinguish it from a plain View:
an App is **clipped by definition** — a program owns its rectangle, so `clip = false` is a
compile error (a path clip keeps its meaning) — and it **scrolls by default**
(`scrolls = y`), with its scroller being **the page itself**: content taller than the
window makes the browser's own page scroll, and an app whose content fits simply has
nothing to scroll (the "fixed window" is that default, idle). Chrome that must not scroll
away declares `ignoreScroll`. An application whose panes scroll and whose window never
does declares `scrolls = none`: the page then never scrolls or bounces under it, even in
a browser that rubber-bands a page that fits the window. The environment attributes below are fed by the runtime from
the window (or the embedding element): you **read** them, you never set them.

```declare
App [ fill = white,
    header: View [ width = { app.hostWidth }, height = 44, fill = #2E6FE0, ignoreScroll = true,
        opacity = { 1 - app.scrollY / 200 },
        Text [ x = 12, y = 13, textColor = white, text = { "scroll — the header fades (scrollY " + Math.round(app.scrollY) + ")" } ]
        ],
    body: View [ y = 44, width = { app.hostWidth }, height = 900,
        Text [ x = 12, y = 20, textColor = slategray, text = "900px of page below the header" ]
        ]
    ]
```

Every fact below is inspectable in a **running** program — `window.__declare.explain("app", attr)`
answers with the live value and its provenance, and `__declare.help()` lists the whole
call surface. See `docs/operational/introspection.md`.

## hostWidth
**Read-only.** The width of the App's host — the window at top level, the embedding
element when embedded. The App's own `width` defaults to it, so read `app.hostWidth` for
responsive layout at any depth. Assigning it is a compile error.

## hostHeight
**Read-only.** The host's height — at top level, the **real visible height**: the layout
viewport, widened to the unzoomed visual viewport where that is larger. The distinction is
iOS: the browser lets content occupy zones the layout viewport excludes (behind collapsed
bar chrome, the home-indicator band), and flow content paints there on its own — so a
pinned overlay sized to the layout viewport alone would cut off above the true bottom.
Neither a pinch nor the software keyboard ever changes it. Size full-height panes to
`app.hostHeight`.

## scrollY
**Read-only.** The App's own scroll offset — which **is the page's**, since the App's
scroller is the page (an interior `scrolls` container exposes its own `scrollY` the same
way). The user's scrolling writes it; read it for scroll-driven
chrome — a fading header, a parallax hero: `opacity = { 1 - app.scrollY / 200 }`. **Read-only**:
to land the page somewhere, call the target view's `scrollIntoView()`; assigning this attribute is
refused. An App with `scrolls = none` has no scroll of its own, and reads `0`.

## pointerX
**Read-only.** The pointer's horizontal position in **viewport space**, live and
continuous — present even between elements, unlike a view's `pointerMove` (which needs the
pointer over it). The runtime feeds it from the free pointer. For cursor effects and
hover-at-a-distance: a `Spring` following `app.pointerX` trails the cursor.

## pointerY
**Read-only.** The pointer's vertical position in viewport space — the twin of `pointerX`.

## pointerHovering
**Read-only.** Whether a **hovering** pointer is over the app right now — true for a
mouse, trackpad or pen, **false for touch**, false once the pointer leaves the window, and
false until it first moves. Gate what *follows* the pointer on it (a cursor dot, a
crosshair). To reveal something on hover, use the view's own `hovered` and give a finger
another way in with `lastPointerType`; to size for the device, read `touchFirst`.

## pointerOverText
**Read-only.** True while the pointer is over an editable or selectable text field. Yield
a custom cursor to the native I-beam by gating on `!app.pointerOverText`, so text stays
comfortably selectable.

## focusedView
**Read-only.** The view that holds keyboard focus in this program, or `null`. A constraint
reading it re-derives as focus moves; to act when it moves, track it
(`trackChanges = ["focusedView"]` on the App, or a watcher's own attribute) and handle
`onChange`. Move focus with `Focus.focus(v)`.

## focusGeometry
**Read-only.** The focused control's live outline in this program — `x`, `y`, `w`, `h`,
`rad`, `view`, `scroller`, `root` — kept current as it moves, scrolls or reshapes, or
`null` when nothing here is focused. What a focus indicator of your own follows; the
library's `FocusRing` reads it.

## tooltipRequest
**Read-only.** The tooltip a view in this program asks for now — its `text` and the view's
box (`x`, `y`, `w`, `h`) — or `null` when none should show. The platform's tip service sets
it, with its conventions (the show delay, an instant retarget while one shows, hiding on a
press); the library's `Tooltip` renders it. Read it only to replace that rendition.

## accessibilitySettings
**Read-only.** The person's accessibility preferences, kept live: `reduceMotion`
(`prefers-reduced-motion`), `increaseContrast` (`prefers-contrast: more`),
`reduceTransparency` (`prefers-reduced-transparency`), and `textScale` (1 until a host
supplies one). Below the App, read it as `provided("accessibilitySettings")`, which reads
from above; on the App itself, as `accessibilitySettings`. A program whose motion should
stand still for someone who asks reads `.reduceMotion` where it moves things.
The motion system does not act on it by itself.

## systemDark
**Read-only.** The OS color-scheme flag — `true` under `prefers-color-scheme: dark`, kept
live as the system theme flips. Theme off it: `theme = { app.systemDark ? darkTokens() : lightTokens() }`.
It is only the OS signal; when you offer a Light/Dark/Auto control, keep your own mode
attribute and read `app.systemDark` as the "auto" case.

## fullScreen
Whether the app fills the screen, **both ways**: it reads `true` while it does, whoever put it
there — and goes back to `false` when the person leaves (Esc, the browser's own control) — and
writing it asks to enter or leave. A browser enters full screen only in answer to a press, so
write it from one; a request it refuses leaves `fullScreen` false. A top-level app takes the
whole page; an embedded app, its own box.

```declare-fragment
Button [ label = { app.fullScreen ? "Exit full screen" : "Full screen" },
    onClick() { app.fullScreen = !app.fullScreen } ]
```

## unsavedChanges
Whether the app holds changes it hasn't saved yet — a fact the program states, usually as a
constraint on whatever does the saving (`unsavedChanges = { app.sync.pending }`). While it is
true the host asks before the app goes: in a browser, closing or leaving the page brings the
browser's own "Leave site?" (its words are the browser's); on the Mac, the window's close
button shows the edited mark, and closing the window or quitting asks first. Save on the way
out too, where you can: `pageVisible` turning false is the moment a page is being put away.

## pageVisible
**Read-only.** Is the page this app lives on **visible** — `false` when the tab is
hidden, the window minimized, or the display asleep; `true` again on return (the
Page Visibility fact; the native host feeds the same attribute from its window's occlusion
state, which also covers covered-by-another-window). Gate ambient motion on it —
`running = { … && app.pageVisible }` — (a `Time` member pauses itself on it, ticks and alarms
both) — and the frame clock empties: a page nobody can see books nothing. A browser window merely
covered by another window may still read `true` (Safari does not report occlusion;
Chrome and the native host do). Per-document, so an embedded app inherits its page's.

## openURL()
Leaves the app for another address: `app.openURL("https://…")` for an external link, or
`app.openURL("../other/other.declare")` for another program. A relative address is relative to
the program that opens it, as its includes, images and islands are, on every host and
whatever page booted it, so a link between two programs works wherever they sit side by side
as they do in the source.
It is not routing within the app — moving between the app's own places is a write to
`location`. It is a service **method**, not an attribute — call it from a handler;
`app.openURL = …` is an error. Running inside another program's island, the call goes to that island first: when
it declares `onNavigate`, the host decides what the link means (a desktop opens a window),
and otherwise the page navigates. The program writes the same call either way.

## followLink()
The **one operation behind every arrival**: a linked
view's activation, an authored href in rendered prose, a pasted URL, and back/forward all
reduce to `app.followLink(ref)`. The reference passes through `onFollowLink` once; an external
reference leaves through `openURL`; a `#…` reference writes `location` — a bare anchor
name (`"#story"`) first derives its destination from the tree, so the author never writes
a compound. An anchored arrival is not finished until the target is rendered, **measured**,
and in the viewport (`revealInset` honored); an anchorless one starts at the top — unless
the app declares `onArrive`, which replaces that landing with the app's own. You
rarely call this yourself — `link` calls it for you — but a handler that computes its
destination may: `app.followLink(picked)`. `followLink(ref, true)` replaces the current history
entry instead of pushing (the `replace` attribute's path).

## onFollowLink
The app-scoped door every arrival passes through, once: a linked view followed, a prose
href, a cold URL, a back or forward step. It receives the reference and **returns the one
to proceed with** — rewrite it, or return `""` to veto the navigation entirely. That
return is what makes it unlike every other handler here, and why it is the place for a
guard ("this address needs a signed-in reader") or a rewrite ("the short link expands to
the real one").

It is declared as an event so the checker admits the handler, but the platform *calls* it
and uses its answer; nothing else in the family does either.

## onArrive
The landing to `onFollowLink`'s door — the same arrival, delivered at the other end. Where
`onFollowLink` holds the reference as a string, `onArrive(target: View)` holds the destination:
the view the reference names — the `shows` view, the anchored view, or the view hosting an
anchored heading — delivered once it exists and has its geometry. Immediately if it is
already standing; settles later if the address named something data had yet to build. The
waiting (and the measurement veto rendered prose needs) is the platform's, never yours.
Declaring the handler **replaces** the built-in scroll landing: write it where your space's
idea of *showing* something is a camera or a pan (`onArrive(target: View) {
app.flyTo(target) }`), and compose the scroll back with `reveal(target)` when you want
both. Fires per follow, not per change of address — arriving where you already are arrives
again — and Back/Forward come through the same door. It never waits for motion: "the glide
landed" is `arrived`, a fact, not an arrival.

## onReady
Fires once, on the App only, when the app's **first settle** has completed — the tree
standing, constraints wired, geometry computed — and before anything presents, so what the
handler does is in the first frame the user sees (answered by `onReady`). Boot is the one
settle with no app handler inside it, which is why its close is delivered as an event; a
handler's own change asks inline with `afterSettle` instead. Ask first whether you need it
at all: readiness is usually a value some constraint derives from. Keep it for the genuinely
once-and-imperative — seed the camera, start the tour, open the socket.

## reveal()
The **default landing, exposed**: `reveal(target)` scrolls the target into view exactly as
an arrival would have — `revealInset` honored, the App itself starting at its top. Exists
so an `onArrive` that wants the scroll *and* more can compose the default back in as its
last step — the same move as `tabOrder()` composing `tabDefault()`. Without a declared
`onArrive` you never call it; the platform already does.

## destinationOf()
The destination part of a location: strips the runtime's own trailing `@name` —
`app.destinationOf("why@story")` is `"why"`. The one string rule the runtime owns;
apps never hand-write that split. This is the comparison `shows` lowers to, exposed so
your own grammar code can agree with it.

## location
The app's slice of the URL — the **fragment**, as one two-way reactive string.
The host seeds it from the URL *before first settle* (a deep link
is just an initial value), mirrors app writes outward (one history entry per changed
settle), and writes it back on back/forward — so navigation, deep links, and the back
button are all the same thing: a `location` write your constraints re-derive from. The
app owns the grammar: read it (`mode = { app.location.split("/")[0] }`), write it to
navigate (`app.location = "why"`). The declared initial is the **default location** —
the URL stays clean while the app is at it. A trailing `@name` reveals the named view
or heading after the settle it causes.

The contract: location is the app's **shareable coordinates** — what a recipient
should see when handed the URL. A draft, a hover, a mid-gesture selection are
ordinary attributes: they never reach the URL (a fragment is never sent to the
server either — location stays client-side), and Back does not traverse them.
A step that Back *should* traverse without ever touching the URL is the
third kind — that is `waypoint`.

## waypoint
The **step** — the half of the history coordinate the Back button retraces and the
URL never shows. `location`'s twin with the opposite visibility: one two-way
reactive string the app owns the grammar of, carried in the History entry itself
rather than in the URL. A history entry is the pair (location, waypoint); one entry
is minted per settle in which either changed — both changing together is one entry,
restored atomically by one Back. Both halves are coordinates on the entry, never
storage, so a **traversal** brings the step back while an **arrival** rebuilds the
app from the URL alone: a reload starts at the declared initial step, exactly as a
pasted URL does — which is the dividing test: *would you hand the value to
a stranger?* Yes → `location`. No, but Back should undo it → `waypoint`. Neither
→ an ordinary attribute. Waypoints are coordinates, never data — derive the data
from the step, keep it under a few kilobytes, and put data that must outlive the
document where data goes, since no coordinate survives an arrival. Because it can never arrive
from outside the app, a waypoint passes no `onFollowLink`; your own parsing is the
gate, and an unrecognized value degrades wherever that parsing sends it. The
crawl never sees waypoints: content that should be indexed derives from
`location` — crawlable and shareable are the same property.

```declare-fragment
App [ location = "", waypoint = "",
    query: string = { app.waypoint },
    submit(text: string) {
        app.waypoint = text                      // Back undoes this turn…
        app.location = "results"                 // …and this move, in one entry
        }
    ]
```

```declare-fragment
App [ location = "home",
    why: View [ visible = { app.location == "why" } ]
    ]
```

## pointerDown
**Read-only.** True while a pointer is held anywhere in the app, alongside `pointerX`/
`pointerY`. It is the app-wide fact, not a per-view one: use `View.pressed` to style the
thing being pressed, and this to suppress something globally for the duration of a drag.

## touchFirst
Whether the device is built for touch: a phone or a tablet, an iPad with a keyboard and
trackpad included (its primary pointer is still the finger). Live, so it re-settles if the
input changes rather than being sampled once at boot. This is the one to size from: hit targets and spacing. (A hover
reveal keys on `lastPointerType`, since a touch-first iPad can still be driven by a trackpad.) Distinct from
`hasTouch`: a touch laptop *has* touch while its primary input is still the pointer.

## hasTouch
Whether the device **has** a touch input at all (`any-pointer`), regardless of which is
primary. Use it for a hit-target *floor* on hybrids — a machine someone might reach out and
tap even though they are mostly using a trackpad. Size from `touchFirst`; raise the floor
from this.

## hasMouse
Whether the device has a mouse, trackpad or stylus at all (`any-pointer: fine`), the mirror
of `hasTouch`. Both can be true at
once; neither tells you which the user is holding right now — `lastPointerType` does.

## lastPointerType
What the user *just* used: `"mouse"`, `"touch"`, or `"pen"`, live. On a hybrid the honest
answer changes per gesture, which is exactly what makes this the right input for hover-only
affordances — and the wrong one for layout, which must not reflow because someone reached
past their trackpad. It is wrong, too, for **what a press does**: a press is the same act from
a mouse, a finger, a pen, the keyboard or a screen reader (which activates with a tap), so a
`press()` that branches on it does something else for some of those people — a first tap that
zooms where a click chooses. Size for a finger with `touchFirst`; let a press mean one thing.

## edges
How the app meets the device's **own** chrome — a phone's notch and home-indicator bar.
`safe` (the default) letterboxes the app inside the safe region: the browser keeps the box
clear of the system chrome, the letterbox bars wear the app's own `fill`, and every
`safe*` inset reads 0 — there is nothing to handle. `edges = cover` is the edge-to-edge
opt-in: the runtime patches `viewport-fit=cover` into the page's viewport meta at mount,
the box extends under the system chrome, and the `safeTop`…`safeRight` facts carry the
real insets for pinned chrome to place itself with. Cover also declares the standalone
intent: the runtime stamps the home-screen web-app metas (`mobile-web-app-capable`,
`apple-mobile-web-app-capable`, status-bar `black-translucent`), so an added-to-Home-Screen
app launches truly full screen. A fact about the app, read at mount — not a runtime
toggle. Desktop browsers are unaffected either way.

In a browser tab the top chrome region is always the browser's; what a covered app
controls there is its **color** — the page behind a top-level app wears the app's `fill`
(live, following a constraint fill), and a `theme-color` meta rides the same path, which
is the channel the browser honors for its own chrome. An app whose fill tracks its content
(the weather app's sky tone) keeps the browser bands reading as part of the app.

## safeTop
**Read-only.** The top safe-area inset in pixels — the notch/status-bar band. `0` while
letterboxed (`edges = safe`) and on any desktop; the device's real number under
`edges = cover`, live across rotation. Pinned top chrome offsets itself with it:
`y = { app.safeTop }`.

## safeBottom
**Read-only.** The bottom safe-area inset — the home-indicator band. A pinned bottom bar
reserves it *below* its buttons: `height = { 56 + app.safeBottom }` with the content
anchored to the bar's top, so the swipe band is the bar's fill rather than dead space.

## keyboardHeight
**Read-only.** How much of the window's foot an on-screen keyboard covers right now — `0`
with no keyboard up, and always `0` on a desktop. A bottom sheet or a composer bar rises by
it so the keyboard never hides what is being typed into.

## underlapBottom
**Read-only.** How much of the bottom of `hostHeight` is the browser's own *retractable*
chrome — `0` while its bars are shown, their height once they retract (and always `0` on
a desktop or the native host).

`hostHeight` reaches the true bottom, including the zones a collapsed toolbar has
vacated, which is the number a full-bleed background wants. Anything a finger must
*reach* wants this one alongside it, because `hostHeight` reads the same whether that
bottom band is the app's to use or the browser's to take back — and while the bars are
retracted, a tap down there summons them instead of landing on the app.

So floating chrome clears the device's band and the browser's in one expression:

```declare-fragment
pill: GlassChip [ ignoreScroll = true,
    y = { app.hostHeight - 60 - Math.max(app.safeBottom, app.underlapBottom) } ]
```

which keeps the control at one place on screen through the collapse, instead of the
constant guess — a fixed 40 of clearance is wasted while the bars are up, and may be too
little once they aren't.

## safeLeft
**Read-only.** The side safe-area insets: `0` in portrait; in landscape the sensor
housing claims one side and rotation re-feeds all four facts. Full-width pinned chrome
insets both edges: `x = { app.safeLeft }`,
`width = { app.width - app.safeLeft - app.safeRight }`.

## safeRight
**Read-only.** The right-side counterpart of `safeLeft` — see it for the landscape story
and the full-width idiom.

## exposes
The names this app offers UP to whatever hosts it — `exposes = ["docH"]`. Each names
one of the app's own attributes; the host reads it with `island.exposed("docH", 0)`
(an island hosting this app) or `tenant.exposed("docH", 0)` (a page, through the handle
`boot()` resolves to). Nothing unlisted is
readable from outside. The down direction is `app.hostProvided(name, default)`, which reads
what the host provides.

## language
The language the program's text is in, as a BCP 47 tag — `"en"` (the default), `"fr"`,
`"pt-BR"`. A screen reader picks its voice by it; a browser's translator and a crawler read it.
A program that is its page puts it on the page; an embedded program, on its own box, so a
French program inside an English page is read in French. Bind it when the program switches
language.

## appName
What this app calls itself — the host reflects it into the window or document title. An
ordinary reactive attribute, so a title that tracks the open document is a constraint rather
than a mechanism: `appName = { "Viewer — " + app.fileName }`. `""` (the default) means no
opinion, and the host keeps whatever title it served.

## hostProvided()
A value this program's host provides — the program that embeds it lists the name in its
island's `provides`; a page embedding it passes `boot({ provides })`. The fallback stands
in when nothing is provided and states the type: a value of a different kind is refused at
the read, with a warning. The name must be a literal. Reactive: when the host's value
changes, everything that read it re-derives.
`theme = { app.hostProvided("theme", app.systemDark ? SanFranciscoDark : SanFrancisco) }`.

## openWindow()
Opens a URL in a new window or tab — the service action, so a `{ }` body never touches the
document. `openURL` is the same-window form. Inside an island, it reaches the island's
`onNavigate` first, as `openURL` does, with `newWindow` true. A relative address is relative to
the program, as `openURL`'s is.

## inspect()
Opens the Inspector on this app, or on an embedded child app when given its island key
(`app.inspect("run:preview")`). Dev tooling: a production build ships a stub unless you
pass `declarec --debug`.

## postToHost()
The tenant's verb to whatever hosts it: `app.postToHost(topic, payload)` delivers to a
host island's `onPost({ topic, payload })`, or, for an app a page booted, to the page's
`boot({ onPost })`. With no host listening it drops with a console note — a verb has no
meaning without a receiver. Continuous values cross as the app's `exposes` names (up)
and `hostProvided` reads (down); postToHost is for commands and occurrences, never state.

## onHostMessage
The inbound half, an event: a host island's `post(topic, payload)`, or an embedding
page's `tenant.post(topic, payload)`, arrives as `onHostMessage(m: IslandMessage)` —
`m.topic`, `m.payload`. Continuous values cross by name, each saying its direction: this app
lists what it offers UP in `exposes`, and the host reads one with the island's
`exposed(name, default)`; the host lists what it offers DOWN in the island's
`provides`, and this app reads one with `app.hostProvided(name, default)`. Both reads are
reactive — constraints over them re-derive when the other side changes the value — and
each value has exactly one owner, so neither side can write what the other offers.

## revealInset
How much room to leave above a view the platform scrolls into place —
an arrival, an anchor in prose, `reveal(target)`. Set it to the height of fixed chrome
so a heading does not land underneath the header that covers it.

## crawlSeeds
Extra references for the build's extraction crawl to visit, beyond the
ones the registry knows and the links each render emits. For a location the program
computes and no rendered link reaches — a deep address assembled from data — list it
here and the crawl emits its document too. An ordinary attribute, read once at boot.
