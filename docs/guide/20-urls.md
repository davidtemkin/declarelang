<!-- nav: URLs, links, history -->
<!-- part: Building -->

# URLs, links and history

This chapter is where an app becomes a **citizen of the web**: a thing with real addresses you
can hand to anyone, a Back button that tells the truth, and pages a crawler can
read — with no router, no history listener, and no server. The browser gives
your user three instruments they already trust — the URL bar, the Back button,
and copy-the-link — and Declare keeps two members for them, the browser's own
pair: [`app.location`](declare-docs:Location), where the user is, and
[`app.history`](declare-docs:History), where they have been. Where the user is has two
parts, divided by a single test:

> **Would you hand this value to a stranger?** If yes, it belongs in the location's
> `address` — the shareable part. If no, but the Back button should still undo it, it
> belongs in its `waypoint` — a *step*. If neither, it is an ordinary attribute, and
> none of this chapter applies to it.

## The address and links

Inside the app, "where the user is" was always just an attribute — a `tab`, a
`chapter`, a `selectedId` — with views deriving from it. Deep linking needs exactly
one new thing: the *place*, reflected in the URL. That is the location's
[`address`](declare-docs:Location.address), a two-way reactive string holding the URL's
fragment — and the views that manifest its values declare so with
[`shows`](declare-docs:View.shows):

```declare
App [ width = 420, height = 200, fill = whitesmoke,
    location: Location [ address = "home" ],

    home: View [ shows = "home", x = 20, y = 20,
        Text [ text = "Home — visit the detail view", link = "#detail" ]
        ],

    detail: View [ shows = "detail", x = 20, y = 20,
        Text [ text = "Detail — the URL ends in #detail. Back returns.", link = "#home" ]
        ]
    ]
```

`shows = "home"` is the visibility you would have written by hand ([`visible`](declare-docs:View.visible) still
composes on top for further gating), and it registers the name:
the compiler now knows every destination, so `link = "#detial"` is a **compile error**
naming the real names, and the crawler knows where to go without guessing. [`link`](declare-docs:View.link)
makes any view a link — no handler: following, the real `<a>` (hover preview,
⌘-click, copy-link), the keyboard stop, and the crawler's edge all come from the one
attribute. The same references work in authored Markdown — `[the detail](#detail)` in
a rendered `.md` follows identically, with no wiring.

**A place that needs an account** shows the sign-in form where it is, rather than sending
the visitor elsewhere: the address stays the one they followed, Back still leaves it, and
once they sign in the page they asked for is already there. Two views share the place, one
for each case:

```declare-fragment
editor: View [ shows = "editor", visible = { app.signedIn }, … ],
editorSignIn: SignInForm [ shows = "editor", visible = { !app.signedIn } ]
```

A place *inside* a destination is named with `anchor = "story"` on a view (headings in
rendered prose are anchors automatically). Link to it as bare `#story` from anywhere: the
compiler and the runtime work out which destination holds it, so the link survives the
content moving. In the URL the anchor rides after the destination as `@story` —
`#guide@story` — which is how a pasted address lands on the right place. The landing
waits for rendered prose to finish measuring before it scrolls, and
`App.revealInset = 56` keeps it clear of a fixed header. Writing the address navigates —
`app.location.address = "detail"`, one history entry per change; `replace = true` beside a
link overwrites instead (a slide deck's arrows must not bury the Back button). The back
button writes the address back and your state re-derives; you never handle a history
event. A deep link is nothing special — an initial value, arriving before first paint. The
declared starting address (`location: Location [ address = "home" ]`) *is* the default,
so the bare URL stays clean; a program that starts at an empty address declares nothing.

## History outside the URL: the waypoint

Some of what an interface remembers fails the stranger test but still deserves the
Back button. The turns of a search session. Which page of a wizard you are on. When
a user presses Back after a refinement they mean *undo that step* — but the words
they typed must never appear in the URL bar, the history dropdown, or
autocomplete. The location's [`waypoint`](declare-docs:Location.waypoint) is the address's
twin with the opposite visibility: one two-way reactive string, grammar your own, whose
writes make history entries **the URL never shows**. The browser carries the value inside the entry itself; Back and
Forward write it back and your constraints re-derive — the same loop, minus the
address bar.

```declare-fragment
App [
    query: string = { app.location.waypoint },

    submit(text: string) {
        app.location.waypoint = text          // Back will undo this turn
        app.location.address = "results"      // …and this move, together
        }
    ]
```

A history entry is the pair — the address and the step. **One entry per settle in
which either changed**: if one settle changes both, as above, that's one entry and
one Back restores both atomically. If a turn refines results in place, the URL
holds still and Back still undoes the turn — back/forward that work, over a URL
that never moves, which is the combination neither part could deliver alone.
`replace = true` on a link overwrites the current entry's whole pair.

Both halves are **coordinates on the entry**, never storage — and that one fact
decides what each kind of arrival gets: **an arrival rebuilds the app from the
URL; a traversal restores the entry's pair.** A **link or handler** writes it. A
**pasted URL** carries the address and *no waypoint* — a stranger gets the place
and none of the session. A **reload** is the same arrival: the URL is all there
is to rebuild from, so the address comes back and the step starts at its declared
initial, however far into a round the user had got. A
**traversal** (Back/Forward) restores the pair — the address passes through
`onFollowLink` exactly as any arrival does; the step is written directly, and
deliberately has no hook: a waypoint can never arrive from outside your app, so
every restored value is one your own code wrote earlier. Your parser is the gate —
an unrecognized step degrades wherever your parsing sends it, same as an
unrecognized fragment. Traversals also land where the user left that entry: the
**app's own** scroll position, stamped as they leave and restored once the
arrival has settled. A scrolling pane *inside* the app keeps no per-entry memory
— if a pane's position is part of the place, it belongs in the address. An
arrival lands at the top, and an `@name` reveals its anchor instead — that much
*is* in the URL.

Only the entry you arrive on is rebuilt. The entries behind it keep their own
coordinates, which is why Back after a reload still walks into the session the
reload started fresh from: a coordinate sits on its entry.

Two disciplines keep waypoints healthy. **Coordinates, never data**: a waypoint
names the step, and the data derives from it — entries are copied per history
entry, so a result set stuffed into one is both a leak of the model and a real
cost (the host warns loudly past 64KB). And **if you catch yourself wanting a
waypoint to survive a paste, it was an address all along** — promote it to the
`address`. If you catch yourself wanting one to survive a *reload*, look again at
what the value is: which step you are on is a coordinate, and a coordinate comes
back by traversal only; what the user typed or scored on the way there is data, and
data that must outlive the page belongs somewhere you put it deliberately: on this
device, in a dataset with a [`storage`](declare-docs:guide:data@data-kept-on-the-device), or on your
server, through a `DataSource`.

| the value | lives in | URL bar | Back undoes it | survives reload | shareable | crawled |
|---|---|---|---|---|---|---|
| which chapter, which product, map position | `location.address` | yes | yes | yes | yes | yes |
| a session's turns, which page of a wizard | `location.waypoint` | no | yes | no | no | no |
| a draft or a setting kept on this device | a `Dataset` with a `storage` | no | no | yes | no | no |
| a hover, a mid-drag selection | ordinary attribute | no | no | no | no | no |

Read the middle row across and you have the whole of it: a waypoint is the
one value the Back button undoes without the URL ever showing it — and everything
else about it, including what a reload does, follows from not being in the URL.

For computed families the grammar after `#` is the app's own — `#deck/q3/47` is a
string you `split`, and `deckId`/`page` derive from it; this documentation's entire
navigation is three lines of exactly that. One discipline makes all of it free, and
you already know it from [Constraints](declare-docs:guide:constraints): **derived
state is never assigned.** Links write the address; everything else derives.

## How the user got here, and Back of your own

Where the user is has a third part, which the runtime writes and your code reads:
[`reachedBy`](declare-docs:Location.reachedBy), how the user reached the entry they are on.
It is `"follow"` when they followed a link or your code moved them, `"address"` when they
opened a pasted or typed link, reloaded or came from a bookmark, and `"back"` or
`"forward"` when they moved among your app's own entries with those buttons. Coming back to
your app from another site is not a move of the app's: it returns as the user left it —
address, waypoint and `reachedBy` — whether the browser kept the page running or loads it
again. It changes with the address and the waypoint,
in the same step, so whatever reads all three sees them agree.

Its commonest reader is motion. A page that comes in on an animation when the user moved
to it, and is simply there when they came back to it, says so in one line:

```declare-fragment
page: View [ visible = { app.slug != "" },
    enterAnimation = { app.location.reachedBy == "follow" ? arrive : null },
    … ]
```

and a slide's direction can follow the browser's:
`x = { app.location.reachedBy == "back" ? -this.width * (1 - t) : this.width * (1 - t) }`.

[`app.history`](declare-docs:History) is where the user has been. The browser's buttons move
through it already; `back()` and `forward()` let your app offer its own, and
`canGoBack` and `canGoForward` say whether they would do anything — a Back button can be
`disabled = { !app.history.canGoBack }`. Both stay within your app's own entries: from
the app's first entry, `back()` does nothing rather than leave the app.

Sometimes a link alone is not enough and you want code to run around an arrival.
Three hooks cover it, from narrowest to widest. `onClick` beside a `link` runs first
— close the menu, then go. A handler may compute its destination and call
[`app.followLink(ref)`](declare-docs:App.method.followLink) itself. And one app-scoped hook sees every arrival — a click, a
prose link, a pasted URL, Back and Forward alike — with how it is being reached, as
`reachedBy` will say it:

```declare-fragment
onFollowLink(ref: string, how: ReachedBy) -> string {
    if (ref == "#pricing") return "#plans"   // moved pages
    return ref                                // "" vetoes
    }
```

On a cold arrival it runs before any data loads — so don't gate access here. Gate at
the destination, where a raw URL cannot walk around it: two views sharing one `shows`
name, split on `visible = { app.authed }`, and the login screen renders with the
address preserved — finishing auth lands the user where they aimed.

`onFollowLink` meets the arrival at the door: the reference is still a string, and
nothing has moved yet. There is also a hook for the other end. **`onArrive`**
delivers the same arrival *landed*: its argument is the view the reference names —
the destination view, or the anchored view inside it — handed to your handler once
it exists and has its real place and size. If the address names something your data
has not built yet, the platform holds the arrival and delivers when it exists; the
waiting is never your code's.

Most apps never write it, because the built-in landing is already right for a page
that scrolls: an arrival starts at the top, an anchor waits for its prose to measure
and scrolls into view. `onArrive` is for the app where scrolling is *not* how you
show something — a canvas the camera zooms across, a map that pans. Declaring the
handler replaces the built-in scroll entirely; showing the target is now yours:

```declare-fragment
onArrive(target: View) { app.flyTo(target) }   // fly the camera instead of scrolling
```

A document that wants the scroll *plus* something more — a highlight pulse on the
anchored view, say — composes the default back in: [`app.reveal(target)`](declare-docs:App.method.reveal) is exactly
the scroll the platform would have done, [`revealInset`](declare-docs:App.revealInset) honored.

Two details make it dependable. It fires per *follow*, not per change of address:
following the reference you already stand at arrives again — no dead clicks — and
Back and Forward pass through the same door, so a camera flight written here answers
them too. And it never waits for motion: the target arrives when it exists and has
geometry, even if it is still moving toward how it will look. "When the motion
lands" is a fact motion itself exposes (`arrived` — [Motion](declare-docs:guide:motion@springs)), not an arrival.

> **From React:** this chapter replaces the router. No route table, no `<Link>`
> component, no guards, no history listener — and the "router state vs app state"
> question dissolves: the place is one reactive value your views derive from like any
> other, and links are attributes the compiler can check.

### Walking through the birds app

`apps/birds/birds.declare` — a field guide of Audubon's plates with an
identification quiz over it — is this whole section as a working app. Run it and
do five things in order:

1. **Click a plate.** The URL becomes `#b/roseate-spoonbill`: an address, and one
   you could paste to anybody.
2. **Press Back.** The plate flies home to its slot on the shelf: the page goes on its
   exit animation, and the plate shares its tile's `matchKey`. **Press Forward**, and the
   page is simply there — it comes in on its animation only when
   `app.location.reachedBy` says the user followed a link to it.
3. **Open the quiz and answer a few questions.** Watch the address bar: it says
   `#quiz` and then never moves again, however long you play.
4. **Press Back mid-round.** The last question un-asks itself. That is the step
   moving, not the address — one history entry per turn, none of them a place.
5. **Paste that `#quiz` URL into a new tab — or just reload the one you're in.**
   Either way you get a *fresh* quiz, because both are arrivals and the session
   was never in the URL to rebuild from. (Press Back once and the round is still
   there: it lives on the entries, not in the page.)

Each of those is one row of the table above, and the source names which is which:
its header comment sorts every value in the program into address, step, or
ordinary attribute — and the flight is none of them: how the user arrived decides it,
so history never hears of it.

One thing you cannot try in this page: the live demos in this guide are embedded
child apps, and an embedded app owns neither the page's URL nor its history —
both belong to the page it sits in ([Embedding](declare-docs:guide:embedding)).
That is why this is a link rather than an embedded page.

## What crawlers see

The crawl rule falls straight out of the stranger test, because **crawlable and
shareable are the same property**: the build walks your app's *locations* —
every destination, every link — and boots each one at its declared starting
waypoint. Bird pages index; quiz rounds cannot, because a round was never an
address. Content you want found must derive from the address. That single rule
is most of what "citizen of the web" means, and the machinery behind it —
static extraction, `?extract`, shipping the crawl baked into the page — is the
subject of [Packaging for production](declare-docs:guide:packaging@what-crawlers-see).

---

**What you can now say:** you can give an app's places addresses and its
sessions a working Back button, decide exactly what the URL bar shows —
including nothing — hand anyone a link that carries the place and none of the
person, and know that what a crawler reads is precisely what a stranger would
see. Your app is a citizen of the web, and nothing about it needed a server.

[Next: **Time and change events** →](declare-docs:guide:time)
