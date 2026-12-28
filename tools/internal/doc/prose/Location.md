**Where the user is**: the App's `location` member, `app.location`. Its `address` is the
shareable part, shown in the address bar after the `#`; its `waypoint` is a step Back
should undo but no one should be handed; `reachedBy` says how the user got here. Each
history entry holds an address and a waypoint, and Back and Forward restore both
together. The app owns what both strings mean: read them like any attribute, derive what
to show from them, and write them to move.

```declare
App [ width = 400, height = 160, fill = whitesmoke,
    location: Location [ address = "home" ],
    page: string = { app.location.address },
    title: Text [ x = 20, y = 20, fontSize = 20, text = { app.page == "home" ? "Home" : "About" } ],
    Button [ x = 20, y = 70, label = { app.page == "home" ? "About" : "Home" },
        press() { app.location.address = app.page == "home" ? "about" : "home" } ]
    ]
```

A program that starts anywhere other than an empty address declares its own,
`location: Location [ address = "home" ]`; the runtime keeps one either way. To hear the
user move, the location takes `trackChanges = ["address"]` and an `onChange` like any
member. The places a program can be are also its links (`link = "#about"`), which the
crawler follows and Back undoes.

## address
The shareable part of where the user is: the URL after its `#`, decoded. Use it for
anything a stranger could be handed in a link — a page, an article, a product: opening the
link lands there, the crawler follows links to it, and `shows`, link checking and
`@anchor` reveals work with it. A trailing `@name` reveals the named view or heading once
the move has settled. Write it, or follow a link, to move: each change is a history entry
(`followLink(ref, true)` overwrites the current one instead). The declared value is the
app's home, where the address bar shows no `#` at all.

## waypoint
A step Back should undo but no one should be handed: one round of a quiz, a turn in a
flow. Stored with the history entry, never in the URL, so a reload or a pasted link
starts it at its declared value; Back and Forward restore it. Coordinates, not data:
derive what the step means from it, keep it to a few kilobytes, and put what must last
where data goes. Changing it makes a new entry at the same address; changing it and
`address` in one handler makes one entry, which one Back undoes.

## reachedBy
How the user reached the entry they are on: `"follow"` (a link pressed, `followLink`, or
the program writing `address` or `waypoint`), `"address"` (a typed or pasted link, a
reload, a bookmark), `"back"`, or `"forward"` — Back and Forward among this app's own
entries, by the browser's buttons or `app.history`'s. Coming back to the app from another
site is not a move of the app's: it returns as the user left it, `reachedBy` with the rest,
whether the browser kept the page running or loads it again. It changes with the address and waypoint,
in the same step, so a constraint reading all three sees them agree. The common reader is
motion: a page that plays its entrance only when the user moved forward to it —
`enterAnimation = { app.location.reachedBy == "follow" ? arrive : null }` — and is simply
there on Back. Read-only.

## animatedByBrowser
Whether the browser animated the move to the entry the user is on, with a transition of its own:
true after Safari's swipe back or forward, which slides the page as the finger goes; false after
a link, an address, or Back and Forward by a button or `app.history`. It speaks of this one move,
not of where the user has been before. It changes with `reachedBy`, in the same step. A program
that animates its own Back reads it so as not to show the move twice:
`duration = { app.location.animatedByBrowser ? 0 : 280 }`. Read-only.
